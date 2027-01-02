// StateManager.js — Runtime persistence only.
//
// All user settings (interval, order, folders, scaling, etc.) now live in
// AppletSettings / settings-schema.json. StateManager holds only what needs
// to survive a Cinnamon restart but is NOT user-configurable via the settings
// panel: global pause, per-monitor pause, per-monitor current image, history,
// trashed paths, and the record of what Wallshift switched off in Cinnamon's own
// slideshow (to put back when Wallshift is removed; see Slideshow.js).

const GLib = imports.gi.GLib;
const Gio  = imports.gi.Gio;

const Extension = imports.ui.extension;
const Me = Extension.getCurrentExtension();
const Utils = Me.imports.modules.Utils;

var StateManager = class StateManager {

    constructor(stateDir) {
        this._stateDir     = stateDir;
        this._statePath    = stateDir + '/state.json';
        this._state        = null;
        this._writePending = false;
        this._writeTimerId = null;
        this._writing      = null;   // Gio.Cancellable of the background write in progress
        this._dirty        = false;  // changed again while that write ran
        this._finalAgain   = false;  // saveSync() ran during it: write the final state once more after
        this._unread       = false;  // state.json was there but could not be read
    }

    // ── Load / Save ────────────────────────────────────────────────────────────

    load() {
        Utils.ensureDir(this._stateDir);

        try {
            let [ok, contents] = GLib.file_get_contents(this._statePath);
            if (ok) {
                this._state = JSON.parse(Utils.bytesToString(contents));
                this._migrate();
                return;
            }
        } catch(e) {
            Utils.warn('Could not load state.json: ' + e.message);
            this._unread = !(e.matches && e.matches(GLib.FileError, GLib.FileError.NOENT));
        }

        this._state = this._defaultState();
    }

    // Debounced background write: a burst of changes within 500 ms is one write,
    // and the write itself runs off the main loop (it waits for the disk to
    // confirm, which can take a while on a busy disk). One write at a time; a
    // change made while one runs is written right after it.
    save() {
        if (this._writePending) return;
        this._writePending = true;
        this._writeTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            this._writePending = false;
            this._writeTimerId = null;
            this._writeAsync();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Synchronous write, for on_applet_removed_from_panel() only: the applet is
    // going, so nothing may be left for later. A background write still running
    // may land after this one with older content (cancelling it cannot stop a
    // rename already under way), so the final state is written once more when it
    // finishes.
    saveSync() {
        if (this._writeTimerId) {
            GLib.source_remove(this._writeTimerId);
            this._writeTimerId = null;
            this._writePending = false;
        }
        this._dirty = false;
        if (this._writing) this._finalAgain = true;
        this._writeSync();
    }

    _writeAsync() {
        if (this._writing) { this._dirty = true; return; }
        let cancellable = new Gio.Cancellable();
        this._writing = cancellable;
        let bytes = new GLib.Bytes(new TextEncoder().encode(JSON.stringify(this._state, null, 2)));
        // replace: written to a temporary file and renamed over state.json, so a
        // crash mid-write never leaves half a file.
        Gio.File.new_for_path(this._statePath).replace_contents_bytes_async(bytes, null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable, (file, res) => {
                try {
                    file.replace_contents_finish(res);
                } catch(e) {
                    if (!cancellable.is_cancelled()) Utils.error('Failed to write state.json: ' + e.message);
                }
                this._writing = null;
                if (this._finalAgain) { this._finalAgain = false; this._writeSync(); return; }
                if (this._dirty) { this._dirty = false; this._writeAsync(); }
            });
    }

    _writeSync() {
        try {
            GLib.file_set_contents(this._statePath,
                JSON.stringify(this._state, null, 2));
        } catch(e) {
            Utils.error('Failed to write state.json: ' + e.message);
        }
    }

    // ── Global pause ───────────────────────────────────────────────────────────

    isPaused()   { return this._state.paused; }
    setPaused(v) { this._state.paused = v; this.save(); }

    // ── Per-monitor pause ──────────────────────────────────────────────────────

    isMonitorPaused(name) {
        return this._state.pausedMonitors.includes(name);
    }

    setMonitorPaused(name, paused) {
        let idx = this._state.pausedMonitors.indexOf(name);
        if (paused && idx === -1) {
            this._state.pausedMonitors.push(name);
            this.save();
        } else if (!paused && idx !== -1) {
            this._state.pausedMonitors.splice(idx, 1);
            this.save();
        }
    }

    // ── What Wallshift switched off in Cinnamon's slideshow ────────────────────

    // The record as saved, or null. It is whatever the file held: the caller
    // checks it (Slideshow.cleanRecord) before trusting any of it.
    getSlideshowRestore() {
        let rec = this._state.slideshowRestore;
        return rec && typeof rec === 'object' ? JSON.parse(JSON.stringify(rec)) : null;
    }

    // Keeps the record (null forgets it).
    setSlideshowRestore(rec) {
        this._state.slideshowRestore = rec || null;
        this.save();
    }

    // ── Trashed paths ──────────────────────────────────────────────────────────

    getTrashedPaths() { return this._state.trashedPaths.slice(); }

    addTrashedPath(path) {
        if (!this._state.trashedPaths.includes(path)) {
            this._state.trashedPaths.push(path);
            this.save();
        }
    }

    // ── Per-monitor current image ──────────────────────────────────────────────

    // Returns { currentImage } for the named monitor, or null if never set.
    getMonitorRecord(name) {
        return this._state.monitors[name] || null;
    }

    // Records the current image path for a monitor (creates the record if needed).
    // Caller must call save() once after updating all monitors.
    setMonitorCurrentImage(name, path) {
        if (!this._state.monitors[name]) {
            this._state.monitors[name] = { currentImage: null };
        }
        this._state.monitors[name].currentImage = path;
    }

    // ── History ────────────────────────────────────────────────────────────────

    getHistoryLength() { return this._state.history.length; }

    // Push a new history snapshot. monitorImages: { 'eDP-1': '/path/img.jpg', ... }
    pushHistory(monitorImages) {
        this._state.history.push({
            timestamp: Date.now(),
            monitors:  Object.assign({}, monitorImages)
        });
        if (this._state.history.length > 100) this._state.history.shift();
        this.save();
    }

    // Returns the history entry `stepsBack` positions from the tip.
    // 0 = most recent (current), 1 = previous, etc. Returns null if out of range.
    getHistoryAt(stepsBack) {
        let idx = this._state.history.length - 1 - stepsBack;
        return idx >= 0 ? this._state.history[idx] : null;
    }

    // Every image path the state holds: current images (unplugged monitors' too)
    // and history. Throws when the saved state could not be read.
    getImagePaths() {
        if (this._unread) throw new Error('state.json could not be read');
        let paths = Object.values(this._state.monitors).map(m => m && m.currentImage);
        for (let entry of this._state.history) paths.push(...Object.values((entry && entry.monitors) || {}));
        return paths.filter(p => typeof p === 'string' && p);
    }

    // ── Internals ──────────────────────────────────────────────────────────────

    _defaultState() {
        return {
            version:        1,
            paused:         false,
            pausedMonitors: [],
            monitors:       {},
            history:        [],
            trashedPaths:   [],
            slideshowRestore: null
        };
    }

    _migrate() {
        let d = this._defaultState();
        for (let key of Object.keys(d)) {
            if (!(key in this._state)) this._state[key] = d[key];
        }
        // Drop old keys that are now owned by AppletSettings
        let obsolete = ['syncMode', 'intervalMinutes', 'intervalSeconds',
                        'imageOrder', 'showNotifications', 'favoritesFolder',
                        'globalFolders', 'lastWallpaperTime', 'previousPictureOptions'];
        for (let key of obsolete) delete this._state[key];
        this._state.version = 1;
    }
};
