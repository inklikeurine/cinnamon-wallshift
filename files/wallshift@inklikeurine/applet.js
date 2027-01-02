// applet.js — Wallshift: local wallpaper rotation for Cinnamon.
//
// All user-facing settings live in AppletSettings (right-click → Configure).
// StateManager/state.json holds only runtime state: pause flags, current images,
// history, and the trashed-paths exclusion list.

const Applet    = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Settings  = imports.ui.settings;
const Main      = imports.ui.main;
const MessageTray = imports.ui.messageTray;
const GLib      = imports.gi.GLib;
const Gio       = imports.gi.Gio;
const St        = imports.gi.St;
const Gtk       = imports.gi.Gtk;
const Clutter   = imports.gi.Clutter;
const Pango     = imports.gi.Pango;

// Local modules, loaded through the applet's own importer, which Cinnamon clears
// on reload, so that reloading the applet re-evaluates them as well. (Through
// imports.searchPath a module stays cached for the life of the Cinnamon process.)
const Extension = imports.ui.extension;
const Me = Extension.getCurrentExtension();
const Utils           = Me.imports.modules.Utils;
const StateManager    = Me.imports.modules.StateManager.StateManager;
const MonitorManager  = Me.imports.modules.MonitorManager.MonitorManager;
const ImagePoolModule = Me.imports.modules.ImagePool;
const ImagePool       = ImagePoolModule.ImagePool;
const BackgroundListModule = Me.imports.modules.BackgroundList;
const Slideshow       = Me.imports.modules.Slideshow;
const FolderWatcher   = Me.imports.modules.FolderWatcher.FolderWatcher;
const CarouselManager = Me.imports.modules.CarouselManager.CarouselManager;
const ThumbnailCacheModule = Me.imports.modules.ThumbnailCache;
const ThumbnailCache  = ThumbnailCacheModule.ThumbnailCache;
const Actions         = Me.imports.modules.Actions;
const Rotation        = Me.imports.modules.Rotation;
const MonitorConfig   = Me.imports.modules.MonitorConfig;
const CarouselLayout  = Me.imports.modules.CarouselLayout;
const OldPictures     = Me.imports.modules.OldPictures;

// normalizePath / absoluteDirOr live in Utils.js (testable outside Cinnamon).
const normalizePath = Utils.normalizePath;
const absoluteDirOr = Utils.absoluteDirOr;

// Strings go through the applet's own gettext domain (Utils._).
const _ = Utils._;

// Our own panel glyphs, in icons/ (added to the icon theme's search path in the
// constructor so they recolour like any symbolic icon).
const ICON_NORMAL = 'wallshift-symbolic';
const ICON_PAUSED = 'wallshift-paused-symbolic';

// Symbolic icons for the menu rows that are not commands (all present in Adwaita,
// Mint-Y's fallback). Command rows take theirs from modules/Actions.js.
const ICONS = {
    monitor:  'video-display-symbolic',
    starred:  'starred-symbolic',
};

// Keyboard shortcuts (Actions.SHORTCUTS): the applet property each setting is
// bound to, and the name it is registered under with Cinnamon.
function shortcutProp(s) { return '_' + s.key.replace(/-/g, '_'); }
function shortcutName(s) { return 'wallshift-' + s.key; }

// The thumbnail clean-up waits this long after startup, out of the way of the
// first wallpaper and of anything else starting with the session.
const PRUNE_DELAY_SECONDS = 120;

// Old combined pictures are looked at this long after the first wallpaper change,
// well after Cinnamon has faded the old picture out.
const OLD_PICTURES_DELAY_SECONDS = 30;

// Thumbnails are made ahead of time a minute after startup, out of the way of
// the first wallpaper; after that, a few seconds after new images or a new
// thumbnail size, once things have settled.
const PRECACHE_FIRST_DELAY_SECONDS = 60;
const PRECACHE_DELAY_SECONDS       = 5;

class WallshiftApplet extends Applet.IconApplet {

    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight);

        this._metadata    = metadata;
        this._instanceId  = instanceId;

        // ── Panel appearance (icon follows the pause state once state is loaded) ─
        const iconDir = metadata.path + '/icons';
        const theme = Gtk.IconTheme.get_default();
        if (theme && !theme.get_search_path().includes(iconDir)) theme.append_search_path(iconDir);
        this.set_applet_icon_symbolic_name(ICON_NORMAL);
        this.set_applet_tooltip(_('Wallshift'));

        // ── Runtime state ──────────────────────────────────────────────────────
        this._destroyed            = false;  // set by on_applet_removed_from_panel()
        this._timerId              = null;
        this._timerStartedAt       = 0;      // GLib monotonic µs when the timer was armed
        this._timerInterval        = 0;      // seconds
        this._changeInProgress     = false;
        this._pendingChange        = false;
        this._historyPosition      = 0;
        this._latestImages         = {};   // the newest picture per monitor, for Next after Previous
        this._imagePools           = new Map();  // monitorName → ImagePool
        this._syncPool             = null;
        this._monitorsReady        = false;
        this._startPending         = false;  // monitors known, rotation not started yet
        this._poolGen              = 0;      // Invalidates a superseded _setupImagePools()
        this._shortcutsRegistered  = false;  // keyboard shortcuts handed to Cinnamon
        this._pruneTimerId         = 0;      // the once-a-session thumbnail clean-up, pending
        this._pruned               = false;
        this._oldPicturesTimerId   = 0;      // the clean-up of old combined pictures, pending
        this._oldPicturesCancel    = null;   // set once it has been scheduled
        this._precacheTimerId      = 0;      // making thumbnails ahead of time, pending
        this._precacheStarted      = false;  // the first run has been asked for
        this._precacheLogged       = false;

        // ── Directories ────────────────────────────────────────────────────────
        this._stateDir = GLib.get_home_dir() + '/.local/share/wallshift';
        // Thumbnails can be made again, so they live in ~/.cache (0.3.0).
        this._thumbBase = GLib.get_user_cache_dir() + '/wallshift';

        // ── Per-monitor config (written by configure.py, watched via FileMonitor) ──
        this._monitorConfigPath    = this._stateDir + '/monitor-config.json';
        this._monitorConfig        = { monitors: {} };
        this._monitorConfigMonitor = null;
        this._monitorConfigTimer   = null;
        this._loadMonitorConfig();
        // The settings dialog signals a manual "Refresh Monitors" by bumping
        // refreshToken in monitor-config.json (which we already watch below).
        this._lastRefreshToken     = this._monitorConfig.refreshToken || 0;
        this._watchMonitorConfig();

        // ── AppletSettings (right-click → Configure) ───────────────────────────
        this._settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        this._bindSettings();

        // ── Modules ────────────────────────────────────────────────────────────
        this._stateManager = new StateManager(this._stateDir);
        this._stateManager.load();
        this._updatePanelIcon();   // rotation may have been paused before a reload

        let toolPath = metadata.path + '/imagetool.py';
        // Each monitor gets its own image through Cinnamon's wallpaper library.
        let bgLibrary = BackgroundListModule.findLibrary();
        this._backgroundList = bgLibrary ? new BackgroundListModule.BackgroundList(bgLibrary) : null;
        // Cinnamon's own slideshow is turned off on the monitors Wallshift rotates
        // (Slideshow.js, Q7): one switch per monitor, kept in the wallpaper list.
        if (this._backgroundList) {
            this._backgroundList.managedNow     = () => this._monitorManager
                ? this._managedNames(this._monitorManager.getMonitors()) : [];
            this._backgroundList.onSlideshowOff = (names, mode) => this._onSlideshowOff(names, mode);
            this._backgroundList.onSlideshowOn  = names => this._onSlideshowOn(names);
            this._backgroundList.onShownChanged = () => this._onShownChanged();
        }

        // ── Carousel ───────────────────────────────────────────────────────────
        if (ThumbnailCacheModule.moveOldCache(this._stateDir + '/thumbnails',
                this._thumbBase + '/thumbnails') === 'moved')
            Utils.log('Thumbnails moved to ' + this._thumbBase + '/thumbnails');
        this._thumbnailCache  = new ThumbnailCache(this._thumbBase, toolPath);
        this._carouselManager = new CarouselManager(
            this._stateManager, this._thumbnailCache, this);
        this._carouselManager.setOptions(this._carouselOptions());

        // ── Panel menu ─────────────────────────────────────────────────────────
        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu        = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this._buildMenu();

        // ── Panel icon: scroll = previous / next; tooltip refreshed on hover ───
        this._scrollSigId = this.actor.connect('scroll-event', (_a, e) => this._onPanelScroll(e));
        this._enterSigId  = this.actor.connect('enter-event', () => { this._updateTooltip(); });

        // ── Wallpaper folders: new and removed images, without a rescan (#5) ───
        this._folderWatcher = new FolderWatcher(root => this._onFolderChanged(root));

        // ── Monitor detection (async) ──────────────────────────────────────────
        this._monitorManager = new MonitorManager(this, this._backgroundList);
        this._monitorManager.init(monitors => this._onMonitorsReady(monitors),
            this._detectionInterval, this._detectionPollEnabled !== false);

    }

    // ── Settings binding ───────────────────────────────────────────────────────

    _bindSettings() {
        let rebuildTimer = () => {
            if (this._monitorsReady && !this._stateManager.isPaused()) this._startTimer();
        };

        // Any change to pool-affecting settings: rebuild pools then immediately
        // apply a new wallpaper so the change is visible at once.
        let rebuildAndChange = () => {
            this._setupImagePools(() => {
                if (this._monitorsReady) {
                    this._historyPosition = 0;
                    this._changeWallpaper();
                }
            });
        };

        this._settings.bind('interval-minutes',   '_intervalMinutes',   rebuildTimer);
        this._settings.bind('interval-seconds',   '_intervalSeconds',   rebuildTimer);
        this._settings.bind('image-order',        '_imageOrder',        rebuildAndChange);
        this._settings.bind('show-notifications', '_showNotifications', null);
        this._settings.bind('favorites-folder',   '_favoritesFolder',   () => {
            if (this._carouselManager) this._carouselManager.refreshFavorite();
        });
        this._settings.bind('sync-mode',     '_syncMode',     rebuildAndChange);
        this._settings.bind('global-folder', '_globalFolder', rebuildAndChange);
        let repoll = () => {
            if (this._monitorManager)
                this._monitorManager.setPollInterval(this._detectionInterval,
                    this._detectionPollEnabled !== false);
        };
        this._settings.bind('detection-interval-minutes', '_detectionInterval', repoll);
        this._settings.bind('detection-poll-enabled', '_detectionPollEnabled', repoll);

        let carousel = () => {
            if (this._carouselManager) this._carouselManager.setOptions(this._carouselOptions());
            this._schedulePrecache();    // a new thumbnail size needs its own thumbnails
        };
        this._settings.bind('carousel-edge',          '_carouselEdge',        carousel);
        this._settings.bind('carousel-thumb-size',    '_carouselThumbSize',   carousel);
        this._settings.bind('carousel-file-names',    '_carouselFileNames',   carousel);
        this._settings.bind('carousel-close-on-pick', '_carouselCloseOnPick', carousel);

        // Keyboard shortcuts: a change re-registers them all (cheap: five keys).
        for (let s of Actions.SHORTCUTS)
            this._settings.bind(s.key, shortcutProp(s), () => this._registerShortcuts());
    }

    // ── Keyboard shortcuts ─────────────────────────────────────────────────────
    //
    // Registered through Cinnamon's xlet keybinding manager, which keys them by
    // the applet's uuid. Cinnamon sets this._uuid only after the constructor, so
    // registering waits for on_applet_added_to_panel(); a binding made earlier
    // would be filed under "null" and never removed. addXletHotKey replaces the
    // previous binding of the same name, and an empty value just removes it.

    _registerShortcuts() {
        if (this._destroyed || !this._uuid) return;
        let km = Main.keybindingManager;
        for (let s of Actions.SHORTCUTS) {
            km.addXletHotKey(this, shortcutName(s), Utils.cleanAccelerators(this[shortcutProp(s)]),
                () => this._onShortcut(s));
        }
        this._shortcutsRegistered = true;
    }

    _unregisterShortcuts() {
        if (!this._shortcutsRegistered) return;
        this._shortcutsRegistered = false;
        for (let s of Actions.SHORTCUTS)
            Main.keybindingManager.removeXletHotKey(this, shortcutName(s));
    }

    _onShortcut(s) {
        if (this._destroyed || !this._monitorsReady || !this._monitorManager) return;
        if (s.composes && this._changeInProgress) return;   // as panel scroll: no pile-up
        if (s.monitor !== 'pointer') { this._runAction(s.action); return; }
        let mon = this._monitorUnderPointer();
        if (!mon) return;
        // A monitor Wallshift leaves alone has no images to show; an open carousel
        // there can still be closed.
        if (!this._getSlotConfig(mon.name).enabled &&
            !(this._carouselManager && this._carouselManager.isOpen(mon.name))) return;
        this._runAction(s.action, mon.name);
    }

    // The monitor under the mouse pointer; the primary one if the pointer is in
    // none of them (a gap between monitors of different sizes).
    _monitorUnderPointer() {
        let monitors = this._monitorManager.getMonitors();
        let [x, y] = global.get_pointer();
        return Utils.monitorAt(monitors, x, y) || monitors.find(m => m.primary) || monitors[0] || null;
    }

    _carouselOptions() {
        return {
            edge:        this._carouselEdge === 'top' ? 'top' : 'bottom',
            thumbSize:   ['small', 'medium', 'large'].includes(this._carouselThumbSize)
                             ? this._carouselThumbSize : 'medium',
            fileNames:   ['hover', 'always', 'never'].includes(this._carouselFileNames)
                             ? this._carouselFileNames : 'hover',
            closeOnPick: !!this._carouselCloseOnPick,
        };
    }

    // Opens configure.py — the single settings window for this applet.
    configureApplet() {
        Utils.launch(['/usr/bin/python3', this._metadata.path + '/configure.py',
                      this._metadata.uuid, String(this._instanceId)]);
    }

    // One monitor's effective settings: Enabled / Scaling / Folder from
    // monitor-config.json (written by configure.py); no folder of its own → the
    // global folder.
    _getSlotConfig(monitorName) {
        let own = MonitorConfig.monitorOverrides(this._monitorConfig, monitorName);
        return {
            enabled: own.enabled,
            scaling: own.scaling,
            folder:  own.folder || normalizePath(this._globalFolder || ''),
        };
    }

    // ── monitor-config.json ────────────────────────────────────────────────────

    // Any unreadable or malformed file gives the empty config (MonitorConfig.parse).
    _loadMonitorConfig() {
        let text = '';
        try {
            let [ok, contents] = GLib.file_get_contents(this._monitorConfigPath);
            if (ok && contents) text = Utils.bytesToString(contents);
        } catch(e) { /* missing file */ }
        this._monitorConfig = MonitorConfig.parse(text);
    }

    _watchMonitorConfig() {
        try {
            let file = Gio.File.new_for_path(this._monitorConfigPath);
            this._monitorConfigMonitor = file.monitor_file(
                Gio.FileMonitorFlags.NONE, null);
            this._monitorConfigMonitor.connect('changed', () => {
                if (this._monitorConfigTimer) {
                    GLib.source_remove(this._monitorConfigTimer);
                }
                this._monitorConfigTimer = GLib.timeout_add(
                    GLib.PRIORITY_DEFAULT, 200, () => {
                        this._monitorConfigTimer = null;
                        this._onMonitorConfigChanged();
                        return GLib.SOURCE_REMOVE;
                    }
                );
            });
        } catch(e) {
            Utils.warn('Could not watch monitor-config.json: ' + e.message);
        }
    }

    _onMonitorConfigChanged() {
        this._loadMonitorConfig();

        // A manual "Refresh Monitors" from the settings dialog: re-detect the
        // topology and set the saved images again, without advancing wallpapers.
        let token = this._monitorConfig.refreshToken || 0;
        if (token !== this._lastRefreshToken) {
            this._lastRefreshToken = token;
            if (this._monitorsReady && this._monitorManager) {
                this._monitorManager.refresh();
            }
            return;
        }

        if (this._monitorsReady) {
            this._setupImagePools(() => this._changeWallpaper());
        }
    }

    // Manual monitor refresh (panel menu + settings dialog). Re-detects the
    // current topology and sets the pictures again immediately.
    _refreshMonitors() {
        if (this._monitorManager) this._monitorManager.refresh();
    }

    _getIntervalSeconds() {
        return Utils.intervalSeconds(this._intervalMinutes, this._intervalSeconds);
    }

    // ── Monitor ready ──────────────────────────────────────────────────────────

    // The first folder scan to finish from here on completes the start. A monitor
    // or settings change made meanwhile replaces this scan with its own, so the
    // start cannot hang on this one's callback.
    _onMonitorsReady(_monitors) {
        this._monitorsReady = true;
        this._startPending  = true;
        this._setupImagePools();
    }

    // Once. onDone is null for the start's own scan, which puts the saved pictures
    // back. A change that replaced it brings its own onDone, which puts pictures
    // up itself, so only the timer is left to start.
    _completeStart(onDone) {
        this._startPending = false;
        if (!onDone) {
            this._restoreOrStart();
            return;
        }
        onDone();
        if (!this._stateManager.isPaused()) this._startTimer();
    }

    // ── Thumbnail clean-up (#6) ────────────────────────────────────────────────
    //
    // Once a session, a while after startup: thumbnails of images no pool holds
    // any more (deleted, trashed, moved, a folder no longer used) are deleted, in
    // the background. Skipped when a chosen folder is missing (an unplugged
    // drive, say): its images would look gone and their thumbnails be lost.

    _schedulePrune() {
        if (this._pruned || this._pruneTimerId || this._destroyed) return;
        this._pruneTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, PRUNE_DELAY_SECONDS, () => {
            this._pruneTimerId = 0;
            this._pruneThumbnails();
            return GLib.SOURCE_REMOVE;
        });
    }

    _pruneThumbnails() {
        if (this._destroyed || !this._thumbnailCache || this._pruned) return;
        if (!this._chosenFoldersPresent()) return;   // try again next session
        let images = new Set();
        let pools = this._syncPool ? [this._syncPool] : [...this._imagePools.values()];
        for (let pool of pools) for (let p of pool.getImages()) images.add(p);
        if (images.size === 0) return;                // never wipe the cache over an empty scan
        this._pruned = true;
        this._thumbnailCache.prune(images, (removed, bytes) => {
            if (removed > 0)
                Utils.log('Removed ' + removed + ' old thumbnails (' + (bytes / 1048576).toFixed(1) + ' MB)');
        });
    }

    // ── Old combined pictures (#43, modules/OldPictures.js; temporary) ─────────
    //
    // Once per start, a while after the first wallpaper change that succeeded.

    _scheduleOldPictures() {
        if (this._oldPicturesCancel || this._destroyed) return;
        this._oldPicturesCancel  = new Gio.Cancellable();
        this._oldPicturesTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, OLD_PICTURES_DELAY_SECONDS,
            () => {
                this._oldPicturesTimerId = 0;
                this._cleanOldPictures();
                return GLib.SOURCE_REMOVE;
            });
    }

    _cleanOldPictures(done) {
        if (this._destroyed) return;
        OldPictures.cleanUp(this._stateDir + '/cache', () => this._picturesInUse(),
            this._oldPicturesCancel, done);
    }

    // Everything that names a picture or a folder of pictures, or null when
    // Cinnamon's wallpaper list can't say what it shows.
    _picturesInUse() {
        let shown = this._backgroundList && this._backgroundList.shownPictures();
        if (!shown) return null;
        let refs = shown.concat(OldPictures.storedReferences(), this._stateManager.getImagePaths(),
            Object.values(this._latestImages || {}),
            [this._favoritesDir(), normalizePath(this._globalFolder || '')]);
        for (let name of Object.keys((this._monitorConfig && this._monitorConfig.monitors) || {}))
            refs.push(MonitorConfig.monitorOverrides(this._monitorConfig, name).folder);
        // A chosen folder above the old pictures' one has them in rotation.
        let pools = this._syncPool ? [this._syncPool] : [...this._imagePools.values()];
        for (let pool of pools)
            for (let path of pool.getImages())
                if (OldPictures.isOldName(path.split('/').pop())) refs.push(path);
        return refs;
    }

    // ── Thumbnails ahead of time ───────────────────────────────────────────────
    //
    // Every image a carousel could show gets its thumbnail made in the background
    // (ThumbnailCache.precache: one low-priority worker, carousel requests first),
    // so scrolling never waits for one.

    _schedulePrecache() {
        if (this._destroyed) return;
        if (!this._precacheStarted) {
            if (this._precacheTimerId) return;          // the first run keeps its minute
            this._precacheTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, PRECACHE_FIRST_DELAY_SECONDS,
                () => this._runPrecache());
            return;
        }
        if (this._precacheTimerId) GLib.source_remove(this._precacheTimerId);
        this._precacheTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, PRECACHE_DELAY_SECONDS,
            () => this._runPrecache());
    }

    _runPrecache() {
        this._precacheTimerId = 0;
        this._precacheStarted = true;
        if (this._destroyed || !this._thumbnailCache) return GLib.SOURCE_REMOVE;
        let jobs = this._precacheJobs();
        if (jobs.length) {
            this._thumbnailCache.precache(jobs, made => {
                if (made > 0 && !this._precacheLogged) {
                    this._precacheLogged = true;
                    Utils.log('Made ' + made + ' carousel thumbnails ahead of time');
                }
            });
        }
        return GLib.SOURCE_REMOVE;
    }

    // What each monitor's carousel would show, at that monitor's thumbnail size
    // (portrait monitors use the turned size), nearest its current image first
    // (the carousel opens there), the monitors taking turns.
    _precacheJobs() {
        let opts = this._carouselOptions();
        let lists = [];
        for (let mon of (this._monitorManager ? this._monitorManager.getMonitors() : [])) {
            let pool = this._syncPool || this._imagePools.get(mon.name);
            if (!pool) continue;
            let images = pool.getImages();
            if (!images.length) continue;
            let size = CarouselLayout.thumbSize(opts.thumbSize, mon.width < mon.height);
            let rec = this._stateManager.getMonitorRecord(mon.name);
            let at = Math.max(0, images.indexOf(rec ? rec.currentImage : null));
            let order = [];
            for (let d = 0; order.length < images.length; d++) {
                if (at + d < images.length) order.push(images[at + d]);
                if (d > 0 && at - d >= 0) order.push(images[at - d]);
            }
            lists.push(order.map(imagePath => ({ imagePath, w: size.w, h: size.h })));
        }
        let jobs = [];
        for (let i = 0; lists.some(l => i < l.length); i++)
            for (let l of lists) if (i < l.length) jobs.push(l[i]);
        return jobs;   // the cache drops repeats (two monitors on one folder and size)
    }

    // Every folder the user chose (the wallpaper folder, and in independent mode
    // each enabled monitor's own) exists right now.
    _chosenFoldersPresent() {
        let folders = [normalizePath(this._globalFolder || '')];
        if (!this._syncMode && this._monitorManager) {
            for (let mon of this._monitorManager.getMonitors()) {
                let own = MonitorConfig.monitorOverrides(this._monitorConfig, mon.name);
                if (own.enabled) folders.push(own.folder || '');
            }
        }
        return folders.every(f => !f || Utils.dirExists(f));
    }

    // ── Image pool management ──────────────────────────────────────────────────

    // (Re)build the per-monitor pools (or the single sync pool) from the current
    // settings and scan their folders asynchronously. `onDone()` fires once every
    // pool is populated. Pools are swapped in immediately (empty), so a timer tick
    // that lands mid-scan simply carries the current images forward. A newer call
    // supersedes an older one still in flight.
    _setupImagePools(onDone) {
        if (!this._monitorManager) return;
        let gen      = ++this._poolGen;
        let monitors = this._monitorManager.getMonitors();
        let trashed  = this._stateManager.getTrashedPaths();
        let order    = this._imageOrder || 'no-repeat';

        // The global folder is the source for sync mode and the per-monitor fallback.
        let globalFolder = normalizePath(this._globalFolder || '');
        let fallback     = (globalFolder && Utils.dirExists(globalFolder))
            ? globalFolder
            : GLib.get_home_dir() + '/Pictures';

        let pools = [];
        if (this._syncMode) {
            this._syncPool = new ImagePool('sync');
            this._syncPool.setFolders([fallback]);
            this._syncPool.setTrashedPaths(trashed);
            this._syncPool.setOrder(order);
            this._imagePools = new Map();
            pools.push(this._syncPool);
        } else {
            this._syncPool = null;
            this._imagePools = new Map();
            for (let mon of monitors) {
                let slot   = this._getSlotConfig(mon.name);
                if (!slot.enabled) continue;
                let folder = (slot.folder && Utils.dirExists(slot.folder))
                    ? slot.folder
                    : fallback;
                let pool = new ImagePool(mon.name);
                pool.setFolders([folder]);
                pool.setTrashedPaths(trashed);
                pool.setOrder(order);
                this._imagePools.set(mon.name, pool);
                pools.push(pool);
            }
        }

        let pending = pools.length;
        let finish = () => {
            if (gen !== this._poolGen) return;   // superseded
            this._updateTooltip();
            if (this._carouselManager) {
                this._carouselManager.updatePools(this._imagePools, this._syncPool);
            }
            if (this._getTotalImageCount() === 0) {
                Utils.warn('No images found in any configured folder');
            }
            this._schedulePrune();       // once a session; uses the pools current then
            this._schedulePrecache();
            if (this._folderWatcher) this._folderWatcher.setFolders(this._poolFolders());
            if (this._startPending) this._completeStart(onDone);
            else if (onDone) onDone();
        };

        if (pending === 0) { finish(); return; }
        // Monitors that share a folder share one `find` run.
        let scanFolder = ImagePoolModule.sharedScanner();
        for (let pool of pools) {
            pool.scan(() => { if (--pending === 0) finish(); }, scanFolder);
        }
    }

    // Every folder some pool takes images from, once each.
    _poolFolders() {
        let pools = this._syncPool ? [this._syncPool] : [...this._imagePools.values()];
        let folders = new Set();
        for (let pool of pools) for (let f of pool.getFolders()) folders.add(f);
        return [...folders];
    }

    // Images came or went somewhere under `root` (FolderWatcher): scan it again
    // and let each pool on it take in the difference. Nothing else changes: the
    // wallpaper stays, the no-repeat cycle carries on.
    _onFolderChanged(root) {
        if (this._destroyed) return;
        let gen   = this._poolGen;
        let pools = (this._syncPool ? [this._syncPool] : [...this._imagePools.values()])
            .filter(p => { let f = p.getFolders(); return f.length === 1 && f[0] === root; });
        if (!pools.length) return;
        ImagePoolModule.findImages(root, paths => {
            if (this._destroyed || gen !== this._poolGen) return;   // pools rebuilt meanwhile
            let changed = false;
            for (let pool of pools) {
                let d = pool.reconcile(paths);
                if (d.added || d.removed) changed = true;
            }
            if (!changed) return;
            this._schedulePrecache();    // thumbnails for the new images
            this._updateTooltip();
            if (this._carouselManager) this._carouselManager.updatePools(this._imagePools, this._syncPool);
        });
    }

    _getTotalImageCount() {
        if (this._syncPool) return this._syncPool.getCount();
        let total = 0;
        for (let pool of this._imagePools.values()) total += pool.getCount();
        return total;
    }

    // ── Timer ──────────────────────────────────────────────────────────────────

    _startTimer() {
        this._stopTimer();
        let interval = this._getIntervalSeconds();
        if (interval <= 0) return;
        this._timerStartedAt = GLib.get_monotonic_time();
        this._timerInterval  = interval;
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, interval, () => {
            if (!this._stateManager.isPaused()) {
                this._historyPosition = 0;
                this._changeWallpaper();
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopTimer() {
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = null;
        }
        this._timerStartedAt = 0;
    }

    _resetTimer() {
        if (!this._stateManager.isPaused()) this._startTimer();
    }

    // ── Rotation decisions (modules/Rotation.js) ───────────────────────────────
    //
    // Which image goes where is decided in Rotation.js from this view of the
    // applet's state; the methods below act on the answer (set the pictures, save).

    _rotationView() {
        return {
            slot:     name => this._getSlotConfig(name),
            current:  name => {
                let rec = this._stateManager.getMonitorRecord(name);
                return rec ? rec.currentImage : null;
            },
            isPaused: name => this._stateManager.isMonitorPaused(name),
            slideshowOn: name => this._slideshowOn(name),
            shows:    (name, path) => !!this._backgroundList && this._backgroundList.shows(name, path),
            exists:   path => Utils.fileExists(path),
        };
    }

    _pictureActions(name) {
        return Rotation.pictureActions(this._rotationView(), name);
    }

    _fileActions(name) {
        return Rotation.fileActions(this._rotationView(), name);
    }

    _slideshowHasAll() {
        return !!this._monitorManager &&
            Rotation.slideshowHasAll(this._rotationView(), this._monitorManager.getMonitors());
    }

    // Each monitor's saved image (files that are gone are skipped).
    _restoreAssignments(monitors) {
        return Rotation.restore(this._rotationView(), monitors);
    }

    // ── Wallpaper change pipeline ──────────────────────────────────────────────

    _restoreOrStart() {
        let monitors    = this._monitorManager.getMonitors();
        let assignments = this._restoreAssignments(monitors);

        if (Object.keys(assignments).length > 0) {
            this._applyImages(monitors, assignments, false, null);
        } else {
            this._changeWallpaper();
        }

        if (!this._stateManager.isPaused()) this._startTimer();
    }

    // Advance all eligible monitors (timer-driven or explicit "Next Wallpaper").
    _changeWallpaper() {
        if (this._changeInProgress) {
            this._pendingChange = true;
            return;
        }
        let monitors = this._monitorManager.getMonitors();
        let plan = Rotation.advance(this._rotationView(), monitors,
            { sync: !!this._syncMode, syncPool: this._syncPool, pools: this._imagePools });
        if (plan.skip === 'sync-empty') Utils.warn('Sync pool is empty — skipping change');
        if (plan.skip === 'no-images')  Utils.warn('No images available on any eligible monitor');
        if (plan.skip) return;
        this._applyImages(monitors, plan.assignments, true, plan.monitorImages);
    }

    // Apply a specific image to one monitor, leaving all others at their current image.
    // In Sync mode every enabled monitor shows the same image, so the image goes to
    // all of them (a carousel click is the only caller that reaches here in Sync mode).
    _applyImageToMonitor(monitorName, path) {
        // Refused on a monitor left to its slideshow. Not by pictureActions: a
        // resumed monitor is taken back from its slideshow through here.
        if (this._changeInProgress ||
            Rotation.leftToSlideshow(this._rotationView(), monitorName)) return;
        let monitors = this._monitorManager.getMonitors();
        let plan = Rotation.applyImage(this._rotationView(), monitors, monitorName, path, !!this._syncMode);
        this._applyImages(monitors, plan.assignments, true, plan.monitorImages);
        this._resetTimer();
    }

    // Advance a single monitor to its next image from its pool.
    _changeMonitorWallpaper(monitorName) {
        if (this._syncMode) {
            // In sync mode all monitors are locked together — do a global change.
            this._changeWallpaper();
            return;
        }
        let pool = this._imagePools.get(monitorName);
        let path = pool ? pool.next() : null;
        if (!path) {
            Utils.warn('Pool empty for ' + monitorName);
            return;
        }
        this._applyImageToMonitor(monitorName, path);
    }

    // Step one monitor back through history.
    _navigateMonitorPrevious(monitorName) {
        if (this._syncMode) {
            // In sync mode, history navigation is global.
            this._navigatePrevious();
            return;
        }
        let sm   = this._stateManager;
        let path = Rotation.monitorPrevious(this._rotationView(), monitorName,
            { length: sm.getHistoryLength(), at: i => sm.getHistoryAt(i) });
        if (path) this._applyImageToMonitor(monitorName, path);
        else      Utils.warn('No previous image in history for ' + monitorName);
    }

    // Core async pipeline: set the wallpaper → save state → notify.
    // Each monitor gets its own image (BackgroundList.js).
    _applyImages(monitors, assignments, isNewChange, monitorImages) {
        if (!this._backgroundList) {     // no CinnamonBg: nothing to set pictures with
            if (!this._noLibraryWarned)
                Utils.warn('Cinnamon\'s wallpaper library is not available, so the wallpaper cannot be set');
            this._noLibraryWarned = true;
            return;
        }
        this._changeInProgress = true;
        this._backgroundList.apply(monitors, assignments, err => {
            this._changeInProgress = false;
            if (this._destroyed) return;   // removed from the panel meanwhile
            if (err) Utils.error('Setting the wallpaper failed: ' + err.message);
            else     this._wallpaperChanged(monitors, assignments, isNewChange, monitorImages);
            this._checkPending();
            this._refreshOpenMenu();   // rows greyed while the write ran
        }, this._managedNames(monitors));
    }

    // ── Cinnamon's own slideshow (modules/Slideshow.js, Q7) ───────────────────────

    // The connectors of the monitors Wallshift rotates: enabled, and not paused.
    _managedNames(monitors) {
        return Slideshow.managedMonitors(this._rotationView(), monitors, !!this._syncMode);
    }

    // Monitor labels for connector names, as the menu writes them: the display name,
    // and the connector too when it differs (two identical monitors share a name).
    _monitorLabels(connectors) {
        let monitors = this._monitorManager ? this._monitorManager.getMonitors() : [];
        return connectors.map(c => {
            let m = monitors.find(x => x.name === c);
            return m && m.displayName && m.displayName !== c ? m.displayName + ' (' + c + ')' : c;
        });
    }

    // A change just turned Cinnamon's slideshow off on `connectors`. Said once, when
    // it happens, and remembered, to put back if Wallshift is removed
    // (_restoreSlideshow, Q8). mode: the background mode the user had, when this
    // change left it.
    _onSlideshowOff(connectors, mode) {
        if (this._destroyed) return;
        this._rememberSlideshow(connectors, mode || null);
        this._notify(_('Wallshift'), Slideshow.turnedOffText(this._monitorLabels(connectors)));
    }

    // The user turned Cinnamon's slideshow back on for monitors Wallshift rotates.
    // Wallshift does not fight it: those monitors are paused.
    _onSlideshowOn(connectors) {
        if (this._destroyed || !this._stateManager) return;
        this._forgetSlideshow(connectors);          // theirs now: nothing of ours to put back there
        for (let c of connectors) this._stateManager.setMonitorPaused(c, true);
        this._updateTooltip();
        this._notify(_('Wallshift'), Slideshow.pausedText(this._monitorLabels(connectors)));
    }

    // A slideshow went on or off, or a picture changed: a carousel on a slideshow
    // monitor closes, and the menu, icon and tooltip follow.
    _onShownChanged() {
        if (this._destroyed) return;
        if (this._carouselManager && this._monitorManager) {
            for (let mon of this._monitorManager.getMonitors())
                if (this._carouselManager.isOpen(mon.name) && !this._pictureActions(mon.name))
                    this._carouselManager.closeCarousel(mon.name);
        }
        this._updateTooltip();
        this._refreshOpenMenu();
    }

    _refreshOpenMenu() {
        if (this.menu && this.menu.isOpen) this._updateMenuState();
    }

    // ── Removing Wallshift puts the slideshow back (Q8) ───────────────────────────
    //
    // What Wallshift turned off is kept in state.json (Slideshow.js says what);
    // when Wallshift is removed for good, only that is turned back on.

    // Keeping the record is a courtesy for later: if it fails, the notice and the
    // pause that go with it still happen.
    _rememberSlideshow(connectors, mode) {
        try {
            let old = Slideshow.cleanRecord(this._stateManager.getSlideshowRestore());
            this._stateManager.setSlideshowRestore(Slideshow.addToRecord(old, connectors, mode));
        } catch (e) {
            Utils.warn('Could not keep a record of the slideshow Wallshift turned off: ' + e.message);
        }
    }

    // The user turned the slideshow on again on these connectors.
    _forgetSlideshow(connectors) {
        try {
            let rec = Slideshow.cleanRecord(this._stateManager.getSlideshowRestore());
            if (rec) this._stateManager.setSlideshowRestore(Slideshow.dropFromRecord(rec, connectors));
        } catch (e) {
            Utils.warn('Could not update the record of the slideshow Wallshift turned off: ' + e.message);
        }
    }

    // Is this a removal for good? Cinnamon calls on_applet_removed_from_panel() for a
    // reload or an update as well, and its deleteConfig is always false for an applet
    // that allows one instance. What differs is the panels' lists, in two cases:
    //  - Wallshift was taken off its panel: it is no longer in `enabled-applets`.
    //  - The panel it sat on was deleted: Cinnamon only removes the panel from
    //    `panels-enabled` and unloads its applets, leaving the entry in
    //    `enabled-applets`. Wallshift's entry then names a panel that is gone.
    // A reload leaves both as they were. A panel whose monitor was unplugged keeps its
    // place in `panels-enabled` (Cinnamon destroys it and builds it again when the
    // monitor returns), and a panel that moves keeps its id, so neither counts.
    // Unsure (a list can't be read, or an entry is not understood): not a removal.
    _removedForGood() {
        try {
            let uuid = this._uuid || this._metadata.uuid;
            let entries = global.settings.get_strv('enabled-applets').filter(e => e.split(':')[3] === uuid);
            if (!entries.length) return true;
            let ids = entries.map(e => e.split(':')[0].replace(/^panel/, ''));
            if (!ids.every(id => /^[0-9]+$/.test(id))) return false;
            let panels = global.settings.get_strv('panels-enabled').map(p => p.split(':')[0]);
            return ids.every(id => !panels.includes(id));
        } catch (e) {
            return false;
        }
    }

    // On a removal for good: turn back on what Wallshift turned off, if the record
    // says so, then forget the record, so a Wallshift added later starts clean.
    // Anything odd (no record, a record of another kind, a monitor that has gone,
    // a slideshow already on again) restores nothing, quietly.
    _restoreSlideshow() {
        try {
            let rec = Slideshow.cleanRecord(this._stateManager.getSlideshowRestore());
            this._stateManager.setSlideshowRestore(null);
            if (rec && this._backgroundList) this._backgroundList.restoreSlideshow(rec.monitors, rec.mode);
        } catch (e) {
            Utils.warn('Could not turn Cinnamon\'s slideshow back on: ' + e.message);
        }
    }

    // Is Cinnamon's slideshow running on this monitor?
    _slideshowOn(name) {
        return !!(this._backgroundList && this._backgroundList.hasSlideshow(name));
    }

    // A monitor was resumed in Wallshift. If Cinnamon's slideshow is on there
    // (it paused the monitor, or the user paused it themselves), changing the
    // picture turns the slideshow off again.
    _onMonitorResumed(name) {
        if (this._destroyed || !this._getSlotConfig(name).enabled) return;
        if (this._stateManager.isMonitorPaused(name)) return;     // paused again meanwhile
        if (this._changeInProgress) {      // a change is being made: do this one after it
            (this._resumeQueue = this._resumeQueue || new Set()).add(name);
            return;
        }
        if (this._slideshowOn(name)) this._changeMonitorWallpaper(name);
    }

    // The new wallpaper is showing: remember it, tell the carousel, notify.
    // Every picture put up becomes its monitor's current one, a step through
    // history included, since Favorite, Trash, Swap and the rest act on that.
    // Only a new change goes into history and is notified.
    _wallpaperChanged(monitors, assignments, isNewChange, monitorImages) {
        if (monitorImages) monitorImages = Rotation.written(this._rotationView(), monitorImages);
        let isChange = !!(isNewChange && monitorImages && Object.keys(monitorImages).length);
        // Monitors whose image actually changed (the rest were carried forward).
        let changed = isChange
            ? Rotation.changedMonitors(this._rotationView(), monitors, monitorImages) : [];
        let shown = {};
        for (let mon of monitors) {
            let asgn = assignments[mon.name];
            // A monitor still running Cinnamon's slideshow was not written to.
            if (asgn && !(this._backgroundList && this._backgroundList.hasSlideshow(mon.name)))
                shown[mon.name] = asgn.path;
        }
        for (let name in shown) this._stateManager.setMonitorCurrentImage(name, shown[name]);
        // The newest pictures, which Next comes back to. A step back leaves them
        // alone; a change made while browsed back replaces the ones it changed.
        this._latestImages = Object.assign({}, this._latestImages, this._historyPosition === 0
            ? shown
            : Object.fromEntries(changed.filter(m => shown[m.name]).map(m => [m.name, shown[m.name]])));
        if (isChange && this._historyPosition === 0) this._stateManager.pushHistory(monitorImages);
        this._stateManager.save();

        for (let name in shown) this._carouselManager.onWallpaperChanged(name, shown[name]);

        if (isChange && this._showNotifications) {
            let entries = changed.map(m =>
                ({ displayName: m.displayName || m.name, path: monitorImages[m.name] }));
            if (entries.length)
                this._notify(_('Wallpaper changed'), Utils.changeNotificationBody(entries));
        }

        this._updateTooltip();
        this._scheduleOldPictures();
    }

    _checkPending() {
        if (this._destroyed) return;
        if (this._pendingChange) {
            this._pendingChange = false;
            this._changeWallpaper();
        }
        if (this._resumeQueue && this._resumeQueue.size) {
            let names = [...this._resumeQueue];
            this._resumeQueue.clear();
            for (let n of names) this._onMonitorResumed(n);
        }
    }

    // ── Global history navigation ──────────────────────────────────────────────

    _navigatePrevious() {
        let step = Rotation.historyStep(this._historyPosition, 'back', i => this._stateManager.getHistoryAt(i));
        if (!step) return;
        this._historyPosition = step.position;
        this._applyHistoryEntry(step.entry);
        this._resetTimer();
    }

    _navigateNext() {
        let step = Rotation.historyStep(this._historyPosition, 'forward', i => this._stateManager.getHistoryAt(i));
        this._historyPosition = step.position;
        if (step.kind === 'advance') {
            this._changeWallpaper();
        } else if (step.kind === 'restore') {
            this._applyHistoryEntry({ monitors: this._latestImages });
        } else {
            this._applyHistoryEntry(step.entry);
        }
        this._resetTimer();
    }

    _applyHistoryEntry(entry) {
        if (!entry || !entry.monitors) return;
        let monitors    = this._monitorManager.getMonitors();
        let assignments = Rotation.fromHistory(this._rotationView(), monitors, entry);
        if (Object.keys(assignments).length === 0) return;
        // A monitor the entry has no picture for (or whose file has gone) keeps
        // its own.
        this._applyImages(monitors,
            Object.assign(this._restoreAssignments(monitors), assignments), false, null);
    }

    // ── Per-monitor favorites & trash ──────────────────────────────────────────

    // Favorite: copy the image into the favorites folder; on an image that is
    // already there, remove that copy (to the system trash) instead.
    _toggleFavorite(monitorName) {
        let rec = this._stateManager.getMonitorRecord(monitorName);
        if (!rec || !rec.currentImage) {
            Utils.warn('Favorite: no current image for ' + monitorName);
            return;
        }
        let src  = rec.currentImage;
        let name = src.split('/').pop();
        let favDir = this._favoritesDir();
        if (!this._isFavorite(src)) {
            this._copyToFavorites(src, ok => {
                if (!ok || this._destroyed) return;
                this._notify(_('Wallshift'), _('Saved to Favorites: %s').replace('%s', name));
                if (this._carouselManager) this._carouselManager.refreshFavorite();
            });
            return;
        }
        // The image itself lives in the favorites folder: removing "the copy"
        // would remove the original, so leave it alone.
        if (src.substring(0, src.lastIndexOf('/')) === favDir) {
            this._notify(_('Wallshift'), _('%s is in your Favorites folder').replace('%s', name));
            return;
        }
        let copy = favDir + '/' + name;
        Utils.spawnAsync(['gio', 'trash', copy], (err, _out, stderr, code) => {
            if (this._destroyed) return;
            if (err || code !== 0) {
                Utils.error('gio trash failed for ' + copy + ': ' + (stderr || (err && err.message) || ''));
                return;
            }
            this._notify(_('Wallshift'), _('Removed from Favorites: %s').replace('%s', name));
            if (this._carouselManager) this._carouselManager.refreshFavorite();
        });
    }

    _favoritesDir() {
        return absoluteDirOr(
            normalizePath(this._favoritesFolder || ''),
            GLib.get_home_dir() + '/Pictures/Wallpaper Favorites',
            'Favorites folder');
    }

    // A file of the same name in the favorites folder counts as favorited.
    _isFavorite(path) {
        if (!path) return false;
        return Utils.fileExists(this._favoritesDir() + '/' + path.split('/').pop());
    }

    _trashMonitorImage(monitorName) {
        let rec = this._stateManager.getMonitorRecord(monitorName);
        if (!rec || !rec.currentImage) return;
        let path = rec.currentImage;
        if (Utils.fileExists(path)) {
            this._trashPath(path, () => this._notify(_('Wallshift'),
                _('Moved to Trash: %s').replace('%s', path.split('/').pop())));
        } else {
            Utils.warn('Trash: ' + path + ' is already gone');
            this._dropFromPools(path);
        }
        // Advance just this monitor to the next image.
        this._changeMonitorWallpaper(monitorName);
    }

    // The folder a monitor's images come from (for the carousel's empty message).
    _folderFor(monitorName) {
        let globalFolder = normalizePath(this._globalFolder || '');
        let fallback = (globalFolder && Utils.dirExists(globalFolder))
            ? globalFolder : GLib.get_home_dir() + '/Pictures';
        if (this._syncMode) return fallback;
        let slot = this._getSlotConfig(monitorName);
        return (slot.folder && Utils.dirExists(slot.folder)) ? slot.folder : fallback;
    }

    // Main.notify() with the applet's icon.
    _notify(title, body) {
        try {
            let source = new MessageTray.SystemNotificationSource();
            Main.messageTray.add(source);
            let icon = new St.Icon({ icon_name: ICON_NORMAL, icon_type: St.IconType.SYMBOLIC, icon_size: 24 });
            let n = new MessageTray.Notification(source, title, body, { icon });
            n.setTransient(true);
            source.notify(n);
        } catch(e) {
            Main.notify(title, body);
        }
    }

    // ── Shared helpers ─────────────────────────────────────────────────────────

    // Copy an image into the favorites folder in the background (`cp`, so a large
    // image is never read on Cinnamon's main thread). done(ok) when finished.
    _copyToFavorites(src, done) {
        let favDir = this._favoritesDir();
        Utils.ensureDir(favDir);
        let dest = favDir + '/' + src.split('/').pop();
        Utils.spawnAsync(['cp', '--', src, dest], (err, _out, stderr, code) => {
            if (err || code !== 0) {
                Utils.error('Favorite copy failed for ' + src + ': ' +
                    ((stderr || '').trim() || (err && err.message) || 'exit ' + code));
                done(false);
                return;
            }
            done(true);
        });
    }

    _dropFromPools(path) {
        for (let pool of this._imagePools.values()) pool.removePath(path);
        if (this._syncPool) this._syncPool.removePath(path);
    }

    // moved() is called once the file is in the trash.
    _trashPath(path, moved) {
        this._dropFromPools(path);
        this._stateManager.addTrashedPath(path);
        Utils.spawnAsync(['gio', 'trash', path], (err, _out, stderr, code) => {
            if (err || code !== 0) {
                Utils.error('gio trash failed for ' + path + ': ' +
                    (stderr || (err && err.message) || ''));
            } else if (moved && !this._destroyed) {
                moved();
            }
        });
    }

    // ── Swap images across monitors ────────────────────────────────────────────

    // Rotate the current image of each monitor onto the next monitor.
    // With 2 monitors this is a pure swap (A↔B).
    // With 3+ it's a left rotation (A→B→C→A).
    _swapImages() {
        let monitors = this._monitorManager.getMonitors();
        let plan = Rotation.swap(this._rotationView(), monitors);
        if (!plan) return;
        this._applyImages(monitors, plan.assignments, true, plan.monitorImages);
        this._resetTimer();
    }

    // ── Open actions ───────────────────────────────────────────────────────────

    _openImageInViewer(path) {
        if (path) Utils.launch(['xdg-open', path]);
    }

    _openCurrentFolder() {
        let monitors = this._monitorManager.getMonitors();
        let fallback = null;
        for (let mon of monitors) {
            let rec = this._stateManager.getMonitorRecord(mon.name);
            if (!rec || !rec.currentImage) continue;
            if (mon.primary) { fallback = rec.currentImage; break; }
            if (!fallback) fallback = rec.currentImage;
        }
        if (!fallback) return;
        let folder = fallback.substring(0, fallback.lastIndexOf('/'));
        Utils.launch(['xdg-open', folder]);
    }

    // ── Monitor topology changes ───────────────────────────────────────────────

    onMonitorsChanged(newMonitors) {
        if (this._carouselManager) this._carouselManager.reopenAll(newMonitors);
        this._setupImagePools(() => {
            let assignments = this._restoreAssignments(newMonitors);
            if (Object.keys(assignments).length === 0) {
                this._changeWallpaper();
                return;
            }
            // A monitor with no picture yet (plugged in for the first time) gets one now.
            let images = Rotation.addMissing(this._rotationView(), newMonitors, assignments,
                { sync: !!this._syncMode, syncPool: this._syncPool, pools: this._imagePools });
            this._applyImages(newMonitors, assignments, !!images, images);
        });
    }

    // ── Panel menu ─────────────────────────────────────────────────────────────
    //
    // Every action row carries a symbolic icon. Static rows (Next, Previous,
    // Pause, Swap, Refresh, Open Image Folder) are built once; the monitor
    // section is rebuilt on every open:
    //   one monitor  → its items sit directly in the menu, no submenu, no Swap
    //   Sync mode    → the same layout, for one of the monitors sharing the image
    //   otherwise    → one submenu per monitor, "· paused" on paused ones

    _buildMenu() {
        this._nextItem = this._actionItem('next');
        this.menu.addMenuItem(this._nextItem);

        this._prevItem = this._actionItem('previous');
        this.menu.addMenuItem(this._prevItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._pauseItem = this._actionSwitch('pause', null, this._stateManager.isPaused());
        this.menu.addMenuItem(this._pauseItem);

        this._swapItem = this._actionItem('swap');
        this.menu.addMenuItem(this._swapItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._monitorSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._monitorSection);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this.menu.addMenuItem(this._actionItem('refresh-monitors'));
        this.menu.addMenuItem(this._actionItem('open-folder'));

        this.menu.connect('open-state-changed', (_menu, open) => {
            if (open) this._updateMenuState(true);
        });
    }

    // Run a command from modules/Actions.js. Every menu row, carousel button,
    // scroll and middle-click goes through here.
    _runAction(id, monitorName, value) {
        if (this._destroyed) return false;
        return Actions.run(this, id, monitorName, value);
    }

    // A menu row for a command; label / icon default to the command's own.
    _actionItem(id, monitorName, label, icon) {
        let def  = Actions.ACTIONS[id];
        let item = new PopupMenu.PopupIconMenuItem(label || def.label(), icon || def.icon, St.IconType.SYMBOLIC);
        item.actionId = id;
        item.connect('activate', () => {
            if (def.closesMenu) this.menu.close();
            this._runAction(id, monitorName);
        });
        return item;
    }

    // A switch row for an on/off command (pause, carousel).
    _actionSwitch(id, monitorName, state, label) {
        let def  = Actions.ACTIONS[id];
        let item = new PopupMenu.PopupSwitchIconMenuItem(label || def.label(), state, def.icon, St.IconType.SYMBOLIC);
        item.actionId = id;
        item.connect('toggled', () => {
            if (def.closesMenu) this.menu.close();
            this._runAction(id, monitorName, item.state);
        });
        return item;
    }

    // Non-clickable file-name row, cut with "…" so a long name never widens the
    // menu; an empty icon slot keeps it lined up with the labels.
    _fileRow(path) {
        let name = path ? path.split('/').pop() : _('(none)');
        let item = new PopupMenu.PopupIconMenuItem(name, null, St.IconType.SYMBOLIC, { reactive: false });
        item.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        item.label.set_style('max-width: 22em;');
        item.label.add_style_class_name('popup-inactive-menu-item');
        return item;
    }

    // opening: the menu was just opened. Otherwise, if it is open, this is a
    // redraw under the user, who keeps the expanded submenu and the focus.
    _updateMenuState(opening) {
        if (!this.menu || !this._monitorManager) return;
        let monitors = this._monitorManager.getMonitors();
        let single   = monitors.length === 1;

        let canGoBack = this._stateManager.getHistoryAt(this._historyPosition + 1) !== null;
        let stuck = this._slideshowHasAll();   // nothing to step through
        this._nextItem.setSensitive(!stuck);
        this._prevItem.setSensitive(canGoBack && !stuck);
        this._pauseItem.setToggleState(this._pauseShown());

        // Swap needs 2+ monitors with images; hidden with one monitor and in Sync mode.
        this._swapItem.actor.visible = !single && !this._syncMode;
        this._swapItem.setSensitive(Rotation.swappable(this._rotationView(), monitors).length >= 2);

        let place = !opening && this.menu.isOpen ? this._holdMenuPlace() : null;
        this._fillMonitorSection(monitors);
        if (place) this._restoreMenuPlace(place);
    }

    // Before a redraw: the monitor whose submenu is expanded, and the row that
    // has the keyboard focus. The focus moves to the menu first: Cinnamon closes
    // a menu whose focused row is destroyed.
    _holdMenuPlace() {
        let rows = this._monitorRows || [];
        let open = rows.find(r => r.id === 'submenu' && r.item.menu.isOpen);
        let focus = global.stage.get_key_focus(), focused = null;
        if (focus && this._monitorSection.actor.contains(focus)) {
            focused = rows.find(r => r.item.actor.contains(focus));
            this.menu.actor.grab_key_focus();
        }
        return { expanded: open && open.monitor, focused };
    }

    // Rows are found again by monitor and command, never by position.
    _restoreMenuPlace(place) {
        let find = (monitor, id) => this._monitorRows.find(r => r.monitor === monitor && r.id === id);
        let sub = find(place.expanded, 'submenu');
        if (sub) sub.item.menu.open(false);
        let row = place.focused && find(place.focused.monitor, place.focused.id);
        if (row && row.item.sensitive) row.item.actor.grab_key_focus();
    }

    _fillMonitorSection(monitors) {
        let single = monitors.length === 1;
        this._monitorSection.removeAll();
        this._monitorRows = [];     // { item, monitor, id: its command or 'submenu' }
        if (monitors.length === 0) {
            this._monitorSection.addMenuItem(
                new PopupMenu.PopupMenuItem(_('(no monitors detected)'), { reactive: false }));
            return;
        }

        if (single) {
            this._addImageItems(this._monitorSection, monitors[0], { carouselLabel: _('Carousel') });
            return;
        }

        if (this._syncMode) {
            let target = Rotation.menuMonitor(this._rotationView(), monitors);
            this._addImageItems(this._monitorSection, target, {
                carouselLabel: _('Carousel (on %s)').replace('%s', this._monitorLabels([target.name])[0]) });
            return;
        }

        for (let mon of monitors) {
            let monName = mon.name;   // the stable identifier; displayName is the EDID name
            let label = mon.displayName +
                (mon.displayName !== monName ? ' (' + monName + ')' : '') +
                (mon.primary ? ' ★' : '');
            if (this._stateManager.isMonitorPaused(monName)) label += ' · ' + _('paused');
            let sub = this._subMenu(label, ICONS.monitor);
            this._monitorRows.push({ item: sub, monitor: monName, id: 'submenu' });
            this._addImageItems(sub.menu, mon, { carouselLabel: _('Carousel'), perMonitor: true });
            this._monitorSection.addMenuItem(sub);
        }
    }

    _subMenu(label, icon) {
        let sub = new PopupMenu.PopupSubMenuMenuItem(label);
        sub.addActor(new St.Icon({ style_class: 'popup-menu-icon', icon_name: icon,
                                   icon_type: St.IconType.SYMBOLIC }), { span: 0, position: 0 });
        return sub;
    }

    // The image actions for one monitor. perMonitor adds that monitor's own
    // Next / Previous / Pause (left out when they would repeat the top rows).
    _addImageItems(menu, mon, opts) {
        let monName = mon.name;
        let rec     = this._stateManager.getMonitorRecord(monName);
        let current = rec ? rec.currentImage : null;

        // Greyed out where the command is not run (Actions.run).
        let usable = this._pictureActions(monName), onScreen = this._fileActions(monName);
        let add = (item, allowed = usable) => {
            if (!allowed) item.setSensitive(false);
            menu.addMenuItem(item);
            this._monitorRows.push({ item, monitor: monName, id: item.actionId });
        };

        add(this._actionSwitch('carousel', monName,
            this._carouselManager.isOpen(monName), opts.carouselLabel));
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        menu.addMenuItem(this._fileRow(current));

        if (opts.perMonitor) {
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            add(this._actionItem('monitor-next', monName));
            add(this._actionItem('monitor-previous', monName));
            add(this._actionSwitch('monitor-pause', monName,
                this._stateManager.isMonitorPaused(monName)), true);
        }

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        let fav = current && this._isFavorite(current);
        add(fav
            ? this._actionItem('favorite', monName, _('Remove from Favorites'), ICONS.starred)
            : this._actionItem('favorite', monName), onScreen);
        add(this._actionItem('trash', monName), onScreen);
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        add(this._actionItem('open-viewer', monName), onScreen);
    }

    // ── Pause Rotation (the top switch, middle-click, the shortcut) ──────────────
    //
    // It pauses everything. With one monitor connected the menu has no Pause row
    // for that monitor, so it also stands for the monitor's own pause: it shows
    // on for that pause too, and turning it off clears both.

    // The connector of the only monitor connected, or null.
    _soleMonitor() {
        let monitors = this._monitorManager ? this._monitorManager.getMonitors() : [];
        return monitors.length === 1 ? monitors[0].name : null;
    }

    // What the switch, the panel icon and the tooltip show. In Sync mode a
    // monitor's own pause stops it only while Cinnamon's slideshow is on there
    // (Slideshow.managedMonitors), so only then does it count.
    _pauseShown() {
        if (this._stateManager.isPaused()) return true;
        let name = this._soleMonitor();
        return !!name && this._stateManager.isMonitorPaused(name) &&
               (!this._syncMode || this._slideshowOn(name));
    }

    _onPauseToggled(paused) {
        let resumed = paused ? null : this._soleMonitor();
        this._stateManager.setPaused(paused);
        if (resumed) this._stateManager.setMonitorPaused(resumed, false);
        if (paused) this._stopTimer();
        else        this._startTimer();
        this._updatePanelIcon();
        this._updateTooltip();
        if (resumed) this._onMonitorResumed(resumed);   // a Cinnamon slideshow there goes off again
    }

    _updatePanelIcon() {
        this.set_applet_icon_symbolic_name(this._pauseShown() ? ICON_PAUSED : ICON_NORMAL);
    }

    // The constructor runs before Cinnamon attaches the applet to its panel, so
    // the icon set there gets no size (it falls back to a small default). Set
    // it again now that the panel's icon size is known.
    on_applet_added_to_panel() {
        this._updatePanelIcon();
        this._registerShortcuts();   // this._uuid is known from here on
    }

    // Rebuilt on every pointer entry, so "next change in …" is current without a timer.
    // The icon is refreshed with it: what it shows also follows a monitor's pause,
    // the monitors connected and Sync mode.
    _updateTooltip() {
        if (!this._stateManager) return;
        this._updatePanelIcon();
        let pausedNames = [];
        if (this._monitorManager && !this._syncMode) {
            for (let m of this._monitorManager.getMonitors())
                if (this._stateManager.isMonitorPaused(m.name)) pausedNames.push(m.displayName);
        }
        this.set_applet_tooltip(Utils.tooltipText({
            count:       this._getTotalImageCount(),
            paused:      this._pauseShown(),
            pausedNames,
            secondsLeft: this._timerId
                ? Utils.secondsUntilNext(this._timerStartedAt, this._timerInterval, GLib.get_monotonic_time())
                : null,
        }));
    }

    // Scroll on the panel icon: up = previous, down = next. Ignored while a
    // change is being made, so a fast scroll cannot pile up changes.
    _onPanelScroll(event) {
        if (this._changeInProgress || !this._monitorsReady) return Clutter.EVENT_STOP;
        let dir = event.get_scroll_direction();
        if (dir === Clutter.ScrollDirection.UP)        this._runAction('previous');
        else if (dir === Clutter.ScrollDirection.DOWN) this._runAction('next');
        return Clutter.EVENT_STOP;
    }

    // ── Applet lifecycle ───────────────────────────────────────────────────────

    on_applet_clicked() {
        this.menu.toggle();
    }

    // Middle-click: pause / resume rotation.
    on_applet_middle_clicked() {
        if (!this._stateManager) return;
        this._runAction('pause');
    }

    // Cinnamon calls this when the applet is removed from a panel and, before
    // main() runs again, when it is reloaded. Nothing else tears an applet down:
    // a destroy() method is never invoked. Everything created in the constructor
    // or later — timers, file monitor, monitors-changed signal, chrome actors,
    // settings bindings, the popup menu — is released here, and in-flight async
    // work (wallpaper changes, folder scans, thumbnails) is told to drop its results.
    on_applet_removed_from_panel(deleteConfig) {
        this._destroyed = true;
        this._poolGen++;                 // any folder scan still running is superseded
        this._pendingChange = false;

        this._stopTimer();
        if (this._pruneTimerId) { GLib.source_remove(this._pruneTimerId); this._pruneTimerId = 0; }
        if (this._precacheTimerId) { GLib.source_remove(this._precacheTimerId); this._precacheTimerId = 0; }
        if (this._oldPicturesTimerId) { GLib.source_remove(this._oldPicturesTimerId); this._oldPicturesTimerId = 0; }
        if (this._oldPicturesCancel) this._oldPicturesCancel.cancel();
        this._unregisterShortcuts();     // global keybindings outlive the applet otherwise
        if (this._scrollSigId) { this.actor.disconnect(this._scrollSigId); this._scrollSigId = 0; }
        if (this._enterSigId)  { this.actor.disconnect(this._enterSigId);  this._enterSigId  = 0; }
        if (this._monitorConfigTimer) {
            GLib.source_remove(this._monitorConfigTimer);
            this._monitorConfigTimer = null;
        }
        if (this._monitorConfigMonitor) {
            this._monitorConfigMonitor.cancel();
            this._monitorConfigMonitor = null;
        }
        if (this._removedForGood()) this._restoreSlideshow();   // before the list is let go
        if (this._backgroundList) {      // wallpaper list: signals, wait timer
            this._backgroundList.destroy();
            this._backgroundList = null;
        }
        if (this._folderWatcher) {       // file monitors, walks, settle and poll timers
            this._folderWatcher.destroy();
            this._folderWatcher = null;
        }
        if (this._monitorManager) {      // monitors-changed signal + poll timer
            this._monitorManager.destroy();
            this._monitorManager = null;
        }
        if (this._carouselManager) {     // chrome actors, tweens, scroll signals
            this._carouselManager.destroy();
            this._carouselManager = null;
        }
        if (this._thumbnailCache) {      // queued thumbnail jobs; in-flight results ignored
            this._thumbnailCache.destroy();
            this._thumbnailCache = null;
        }
        if (this._stateManager) {        // flush the debounced state.json write
            this._stateManager.saveSync();
        }
        if (this._settings) {            // unbind keys, unregister from the settings manager
            this._settings.finalize();
            this._settings = null;
        }
        if (this.menu) {                 // the popup actor lives in Main.uiGroup
            this.menu.destroy();
            this.menu = null;
        }
        if (this.menuManager) {
            this.menuManager.destroy();
            this.menuManager = null;
        }
    }
}


function main(metadata, orientation, panelHeight, instanceId) {
    return new WallshiftApplet(metadata, orientation, panelHeight, instanceId);
}
