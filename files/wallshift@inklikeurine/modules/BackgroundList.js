// BackgroundList.js — Sets each monitor's wallpaper.
//
// Cinnamon 6.8 draws wallpapers itself, one picture per monitor, through its
// CinnamonBg library (the same one its Backgrounds settings use). Wallshift puts
// that library in its "independent" mode, one entry per monitor, and gives each
// monitor's entry the original image file and its fit.
//
// The list loads asynchronously: it is empty until Cinnamon reports the monitors,
// about a second after it is made, and switching the mode rebuilds it, again
// reported later. A change asked for meanwhile waits, and fails after
// READY_TIMEOUT_SECONDS so the applet is never stuck waiting.
//
// Cinnamon 6.8 has its own slideshow, a switch on each monitor's entry. On the
// monitors Wallshift rotates ("managed" ones, named by the caller) a change turns
// that switch off in the same save() as the picture (and calls onSlideshowOff
// with those connectors). If the switch is turned on
// again later (System Settings), onSlideshowOn(connectors) is called, and the
// caller decides what to do; read from the switch, never from config-changed
// alone, since Wallshift's own saves send that signal too. A monitor that is not
// managed and has its slideshow on is left alone: nothing is written to it.
// When Wallshift is removed for good it puts the slideshow back on the monitors it
// turned it off on (restoreSlideshow(), Q8), and the background mode the user had.
// Who is managed changes whenever a monitor is paused or resumed, so when the
// caller sets managedNow() it is asked each time (at the save, and when looking
// for a slideshow turned on); otherwise the list given to the last apply() is used.

const GLib = imports.gi.GLib;
const Gio  = imports.gi.Gio;

const Extension = imports.ui.extension;
const Me = Extension.getCurrentExtension();
const Utils = Me.imports.modules.Utils;

const READY_TIMEOUT_SECONDS = 15;

// Wallshift's scaling names → the fit Cinnamon stores.
var PICTURE_OPTIONS = {
    'zoom':    'zoom',
    'fit':     'scaled',
    'stretch': 'stretched',
    'center':  'centered',
    'tile':    'wallpaper'
};

// Cinnamon's wallpaper library, or null where there is none.
var findLibrary = function() {
    try {
        return imports.gi.CinnamonBg;
    } catch (e) {
        return null;
    }
};

var BackgroundList = class BackgroundList {

    // Bg: the CinnamonBg library (findLibrary()); tests pass a stand-in.
    // timeoutSeconds: how long a change waits for the list (tests shorten it).
    constructor(Bg, timeoutSeconds) {
        this._Bg      = Bg;
        this._timeout = timeoutSeconds || READY_TIMEOUT_SECONDS;
        this._list    = Bg.List.new();
        this._pending = null;       // { assignments, callbacks, switched }
        this._timerId = 0;
        this._saved   = new Set();  // monitors whose entry Wallshift has fully saved
        this._unmatched = null;     // the last assignments, while one had no entry yet
        this._managed = null;       // Set of the connectors Wallshift rotates (last apply)
        this._reported = new Set(); // connectors whose slideshow turned on was reported, until it goes off
        this.managedNow = null;     // function() → connectors Wallshift rotates right now (kept current by the caller)
        this.onSlideshowOff = null; // function(connectors, mode): a change turned Cinnamon's slideshow off there; mode: 'mirror' or 'spanned' when the same change left that mode for independent, else null
        this.onSlideshowOn = null;  // function(connectors): the user turned a slideshow back on
        this.onShownChanged = null; // function(): a slideshow went on or off, or a picture changed
        this._shown = '';           // what the list showed, as last seen
        this._signalIds = [
            this._list.connect('config-changed',   () => {
                this._flush();
                this._checkSlideshow();
                this._checkShownChanged();
            }),
            // Only a picture moved (a slideshow's tick, a wallpaper picked by hand).
            this._list.connect('picture-uri-changed', () => this._checkShownChanged()),
            this._list.connect('monitors-changed', () => {
                this._onMonitorsChanged();
                this._checkShownChanged();
            }),
        ];
    }

    // Show each monitor's assigned image.
    //
    // monitors:    Monitor[] (only the names are used; Cinnamon has the layout)
    // assignments: { 'DP-1': { path: '/img.jpg', scaling: 'zoom' }, ... }
    //              Monitors without one keep the picture they have.
    // callback:    function(err), once the settings are written or have failed
    // managed:     optional, the connectors Wallshift rotates (an array). Their
    //              slideshow is turned off; a monitor outside it with a slideshow
    //              on is not written to. Without it the slideshow is not looked at.
    //
    // A change asked for while an earlier one still waits joins it (the newer
    // image wins for a monitor in both, the newer list of managed monitors wins),
    // and both callbacks get the result.
    apply(monitors, assignments, callback, managed) {
        let p = this._pending;
        if (p) {
            p.assignments = Object.assign({}, p.assignments, assignments);
            p.callbacks.push(callback);
            if (managed) p.managed = new Set(managed);
        } else {
            this._pending = { assignments, callbacks: [callback], switched: false,
                              managed: managed ? new Set(managed) : null };
            this._armTimeout();
        }
        if (managed) this._managed = new Set(managed);
        this._flush();
    }

    // The monitors Cinnamon's wallpaper list has: { connector, index, … } each, []
    // until it has loaded. It follows the window manager a moment behind.
    monitorInfos() {
        return this._list ? this._list.get_monitor_infos() : [];
    }

    // callback() each time those monitors change; returns a function that stops it.
    watchMonitors(callback) {
        let list = this._list;
        let id = list.connect('monitors-changed', () => callback());
        return () => list.disconnect(id);
    }

    // The picture and slideshow source of every entry the list shows, or null when
    // that can't be told: not loaded yet, or a change still waiting.
    shownPictures() {
        if (!this._list || this._pending || !this._ready()) return null;
        let shown = [];
        for (let i = 0; i < this._list.get_n_items(); i++) {
            let item = this._list.get_item(i);
            shown.push(item.picture_uri, item.slideshow_source);
        }
        return shown;
    }

    // Is a Cinnamon slideshow running on this monitor right now?
    hasSlideshow(connector) {
        if (!this._list) return false;
        for (let i = 0; i < this._list.get_n_items(); i++) {
            let item = this._list.get_item(i);
            if (item.connector === connector) return !!item.slideshow;
        }
        return false;
    }

    // Does the monitor show this file? False when that can't be told: not loaded
    // yet, a change still waiting, or no entry for the connector (mirror and
    // spanned have none per monitor). Compared as paths, since one file's URI
    // can be written in more than one way.
    shows(connector, path) {
        if (!this._list || this._pending || !this._ready() || !path) return false;
        for (let i = 0; i < this._list.get_n_items(); i++) {
            let item = this._list.get_item(i);
            if (item.connector !== connector) continue;
            if (!item.picture_uri) return false;
            return Gio.File.new_for_uri(item.picture_uri).get_path() ===
                   Gio.File.new_for_path(path).get_path();
        }
        return false;
    }

    // Wallshift is removed for good: turn the slideshow back on where Wallshift
    // turned it off, as it was (Q8). Nothing else is touched: the pictures stay,
    // and Cinnamon picks the slideshow's next picture itself.
    //   connectors: the monitors it was turned off on
    //   mode: 'mirror' or 'spanned' if Wallshift had to leave that mode (it goes
    //         back to it), else null
    // Done at once, on the list as it is: there is no waiting for anything, since
    // the entries are changed and saved first and the mode is written last.
    // Returns the connectors it turned the slideshow on for ([] when it did
    // nothing: the list is not loaded, a monitor has gone, the slideshow is on
    // already there, or the user changed the mode since: that is theirs now).
    restoreSlideshow(connectors, mode) {
        let done = [];
        try {
            if (!this._list || !this._ready() || !Array.isArray(connectors)) return done;
            if (this._list.get_mode() !== this._Bg.Mode.INDEPENDENT) return done;
            for (let i = 0; i < this._list.get_n_items(); i++) {
                let item = this._list.get_item(i);
                if (!connectors.includes(item.connector) || item.slideshow) continue;
                item.slideshow = true;
                done.push(item.connector);
            }
            if (!done.length) return done;
            this._list.save();
            // Mirror and spanned show the first entry on every monitor; it keeps the
            // slideshow switch just saved. The mode is written after the save.
            let back = typeof mode === 'string' ? this._Bg.Mode[mode.toUpperCase()] : undefined;
            if (back !== undefined && back !== this._Bg.Mode.INDEPENDENT) this._list.set_mode(back);
        } catch (e) {
            Utils.warn('Could not turn Cinnamon\'s slideshow back on: ' + e.message);
            return [];
        }
        return done;
    }

    destroy() {
        if (this._list) {
            for (let id of this._signalIds) this._list.disconnect(id);
            this._signalIds = [];
            this._list = null;
        }
        this._clearTimeout();
        this._pending = null;      // its callbacks are never called; the applet is gone
        this._unmatched = null;
        this._managed = null;
        this._reported.clear();
        this.managedNow = null;
        this.onSlideshowOff = null;
        this.onSlideshowOn = null;
        this.onShownChanged = null;
    }

    // ── Internal ───────────────────────────────────────────────────────────────

    // A monitor Wallshift knows about but the list did not have yet (just
    // plugged in) gets its image once the list has it.
    _onMonitorsChanged() {
        if (!this._pending && this._unmatched) {
            this._pending = { assignments: this._unmatched, callbacks: [], switched: false,
                              managed: this._managed ? new Set(this._managed) : null };
            this._unmatched = null;
            this._armTimeout();
        }
        this._flush();
    }

    // 'mirror' / 'spanned' for a mode Wallshift leaves when it takes over, else null.
    _modeName(mode) {
        for (let name of ['MIRROR', 'SPANNED'])
            if (this._Bg.Mode[name] === mode) return name.toLowerCase();
        return null;
    }

    _ready() {
        return this._list.get_monitor_infos().length > 0 && this._list.get_n_items() > 0;
    }

    _flush() {
        let p = this._pending;
        if (!p || !this._ready()) return;

        // One entry per monitor. The switch is written at once but the list
        // rebuilds later and says so with config-changed, which calls this again.
        if (this._list.get_mode() !== this._Bg.Mode.INDEPENDENT) {
            if (!p.switched) {
                p.switched = true;
                p.modeBefore = this._modeName(this._list.get_mode());
                this._list.set_mode(this._Bg.Mode.INDEPENDENT);
            }
            return;
        }

        let fullSave = p.switched, changed = false, matched = 0, slideshowOff = [];
        let managed = this._currentManaged(p.managed);
        for (let i = 0; i < this._list.get_n_items(); i++) {
            let item = this._list.get_item(i);
            let mine = !!managed && managed.has(item.connector);
            // Cinnamon's slideshow goes off here, in the same save() as the picture.
            if (mine && item.slideshow) {
                item.slideshow = false;
                fullSave = true;
                slideshowOff.push(item.connector);
                this._reported.delete(item.connector);   // if it is turned on again, that is news again
            }
            let asgn = p.assignments[item.connector];
            if (!asgn || !asgn.path) continue;
            matched++;
            if (managed && item.slideshow && !mine) continue;   // that slideshow is not ours to override
            let uri  = Gio.File.new_for_path(asgn.path).get_uri();
            let opts = PICTURE_OPTIONS[asgn.scaling] || 'zoom';
            if (item.picture_uri !== uri) { item.picture_uri = uri; changed = true; }
            if (item.picture_options !== opts) { item.picture_options = opts; fullSave = true; }
            if (!this._saved.has(item.connector)) fullSave = true;
        }

        this._pending = null;
        this._clearTimeout();
        let wanted = Object.keys(p.assignments).filter(n => p.assignments[n] && p.assignments[n].path).length;
        this._unmatched = matched < wanted ? p.assignments : null;
        if (wanted > 0 && matched === 0) {
            this._finish(p, new Error('none of the monitors is in Cinnamon\'s wallpaper list'));
            return;
        }
        try {
            // A rotation moves pictures only, and save_pictures() leaves every
            // other stored entry as it was (a monitor unplugged right now keeps
            // its own). A new fit, the mode switch, or a monitor not yet saved
            // this session needs the whole list written.
            if (fullSave) {
                this._list.save();
                for (let i = 0; i < this._list.get_n_items(); i++)
                    this._saved.add(this._list.get_item(i).connector);
            } else if (changed) {
                this._list.save_pictures();
            }
        } catch (e) {
            this._finish(p, e);
            return;
        }
        this._finish(p, null);
        if (slideshowOff.length && this.onSlideshowOff) this.onSlideshowOff(slideshowOff, p.modeBefore || null);
        this._checkShownChanged();   // our own save may send no signal
    }

    // Any monitor, rotated or not: the menu greys out by what each one shows. A
    // slideshow's own ticks don't count, its monitor is greyed out anyway.
    _checkShownChanged() {
        if (!this._list) return;
        let entries = [];
        for (let i = 0; i < this._list.get_n_items(); i++) {
            let item = this._list.get_item(i);
            entries.push([item.connector, item.slideshow ? true : item.picture_uri]);
        }
        let now = JSON.stringify(entries);
        if (now === this._shown) return;
        this._shown = now;
        if (this.onShownChanged) this.onShownChanged();
    }

    // The user turned a slideshow on for a monitor Wallshift rotates. Looked for
    // on every config-changed, but only when no change of ours is waiting (the
    // mode switch copies a slideshow to every entry before we have turned it off).
    _checkSlideshow() {
        if (this._pending || !this.onSlideshowOn || !this._list) return;
        let managed = this._currentManaged(this._managed);
        if (!managed) return;
        let on = [];
        for (let i = 0; i < this._list.get_n_items(); i++) {
            let item = this._list.get_item(i);
            if (!item.slideshow) { this._reported.delete(item.connector); continue; }
            // Each slideshow turned on is reported once, however often the list changes after.
            if (managed.has(item.connector) && !this._reported.has(item.connector)) on.push(item.connector);
        }
        if (!on.length) return;
        for (let c of on) this._reported.add(c);
        if (this._managed) for (let c of on) this._managed.delete(c);
        this.onSlideshowOn(on);
    }

    // The monitors Wallshift rotates now: asked of the caller when it has said how
    // (it knows which are paused), else the list from the last apply().
    _currentManaged(fallback) {
        if (this.managedNow) {
            try { return new Set(this.managedNow()); } catch (e) { /* use the list we have */ }
        }
        return fallback ? new Set(fallback) : null;
    }

    _finish(p, err) {
        for (let cb of p.callbacks) cb(err);
    }

    _armTimeout() {
        this._clearTimeout();
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, this._timeout, () => {
            this._timerId = 0;
            let p = this._pending;
            this._pending = null;
            if (p) this._finish(p, new Error('Cinnamon\'s wallpaper list did not load'));
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearTimeout() {
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
    }
};
