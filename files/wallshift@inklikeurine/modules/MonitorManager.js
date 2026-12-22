// MonitorManager.js — Which monitors are connected, and what they are called.
//
// The connector name ("eDP-1", "HDMI-1") is the key of everything Wallshift
// saves per monitor, so both sources below give the same names.
//
// Cinnamon 6.8 and newer: the names come from Cinnamon's wallpaper list
// (CinnamonBg, through BackgroundList), the geometry and the primary monitor
// from the window manager (global.display). GDK is not asked: on Wayland it is
// Xwayland, which is not there yet when Cinnamon loads applets at login, and it
// counts a scaled screen in other units than Cinnamon does. The wallpaper list
// follows the window manager a moment later and says so with its own signal;
// until the two agree, the list from before is kept.
//
// Cinnamon 6.6 (X11) has no such list and gives applets no names, so GDK is
// asked. GDK learns of a monitor change after Cinnamon has announced it, so
// GDK's own signal is watched too.
//
// Friendly names come from /sys/class/drm/.../edid. No subprocesses, no
// blocking library initialisation.
//
// Each monitor object has:
//   name:        connector name, e.g. "eDP-1", "HDMI-1"
//   displayName: EDID model name, e.g. "Acer CB272U" — falls back to `name`
//   width, height, x, y: geometry in Cinnamon's screen units (as global.get_pointer())
//   primary: true if this is the primary output

const Gdk  = imports.gi.Gdk;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;

const MonitorConfig = require('./modules/MonitorConfig');   // relative to the applet dir, as in applet.js
const Utils         = require('./modules/Utils');

var MonitorManager = class MonitorManager {

    // wallpapers: the BackgroundList on Cinnamon 6.8 and newer, null on 6.6.
    constructor(applet, wallpapers) {
        this._applet      = applet;
        this._wallpapers  = wallpapers || null;
        this._monitors    = [];
        this._known       = false;    // a list with at least one monitor has been read
        this._onReady     = null;
        this._signalId    = null;
        this._unwatch     = null;     // stops watching the wallpaper list (6.8)
        this._gdkScreen   = null;     // the screen watched, and its signal (6.6)
        this._gdkSignalId = null;
        this._signature   = '';
        this._pollMinutes = 30;
        this._pollEnabled = true;
        this._pollId      = null;
    }

    // onReady(monitors) is called once, with the first list: at once if it can
    // be read now, else as soon as a signal (or the re-check) brings it.
    // pollMinutes: how often to re-query the topology as a fallback for cases
    // where no signal fires (e.g. ports swapped between same-resolution outputs).
    // pollEnabled false: rely on the signals (and Refresh Monitors) alone.
    init(onReady, pollMinutes, pollEnabled) {
        if (pollMinutes) this._pollMinutes = pollMinutes;
        if (pollEnabled === false) this._pollEnabled = false;
        this._onReady  = onReady;
        this._signalId = Main.layoutManager.connect('monitors-changed',
            () => this._reconcile());
        if (this._wallpapers)
            this._unwatch = this._wallpapers.watchMonitors(() => this._reconcile());
        this._startPolling();
        this._reconcile();
    }

    destroy() {
        if (this._signalId) {
            Main.layoutManager.disconnect(this._signalId);
            this._signalId = null;
        }
        if (this._unwatch) {
            this._unwatch();
            this._unwatch = null;
        }
        if (this._gdkSignalId) {
            this._gdkScreen.disconnect(this._gdkSignalId);
            this._gdkSignalId = null;
            this._gdkScreen = null;
        }
        this._stopPolling();
    }

    getMonitors() {
        return this._monitors.slice();
    }

    // Change the polling cadence at runtime (bound to the settings spinbutton).
    setPollInterval(minutes, enabled) {
        this._pollMinutes = minutes || 30;
        if (enabled !== undefined) this._pollEnabled = !!enabled;
        this._startPolling();   // restarts (or, when disabled, just stops) the timer
    }

    // Force an immediate re-detection and recompose — used by the manual
    // "Refresh Monitors" actions. Always notifies the applet so the user sees
    // an effect even when the topology turns out to be unchanged.
    refresh() {
        if (!this._known) {
            this._reconcile();
            return;
        }
        let monitors = this._query();
        if (monitors && monitors.length) {
            this._monitors = monitors;
            this._signature = this._topologySignature();
        }
        this._applet.onMonitorsChanged(this._monitors);
    }

    // ── Internal ───────────────────────────────────────────────────────────────

    // The monitors now, or null when that cannot be told yet (no display, or
    // the wallpaper list has not caught up with the window manager).
    _query() {
        try {
            return this._wallpapers ? this._queryCinnamon() : this._queryGdk();
        } catch (e) {
            Utils.warn('Could not read the monitors: ' + e.message);
            return null;
        }
    }

    _queryGdk() {
        let display = Gdk.Display.get_default();
        if (!display) return null;
        let screen   = Gdk.Screen.get_default();
        let n        = display.get_n_monitors();
        let monitors = [];

        for (let i = 0; i < n; i++) {
            let mon = display.get_monitor(i);

            // get_connector() was added in GDK 3.22 but may not be bound in all
            // Cinnamon GJS environments — fall back to the older Screen API.
            let connector = null;
            try { connector = mon.get_connector(); } catch(e) {}
            if (!connector) {
                try { connector = screen.get_monitor_plug_name(i); } catch(e) {}
            }
            connector = connector || ('Monitor-' + i);

            monitors.push(this._monitor(connector, mon.get_geometry(), mon.is_primary()));
        }
        return monitors;
    }

    _queryCinnamon() {
        let Meta = imports.gi.Meta;
        let count = global.display.get_n_monitors();
        let windowManager = Meta.MonitorManager.get();
        let found = [];
        for (let info of this._wallpapers.monitorInfos()) {
            let index = windowManager.get_monitor_for_connector(info.connector);
            // Gone, or at another place than the list says: it is from before the change.
            if (index < 0 || index !== info.index) return null;
            found.push({ connector: info.connector, index });
        }
        for (let i = 0; i < count; i++)
            if (!found.some(f => f.index === i)) return null;   // a monitor with no name yet

        // The window manager's order (the primary first). Mirrored monitors share
        // an index: on X11 each is listed, on Wayland one, as GDK listed them (and
        // as it still does for configure.py).
        found.sort((a, b) => a.index - b.index);
        let first = i => i === 0 || found[i - 1].index !== found[i].index;
        if (Meta.is_wayland_compositor()) found = found.filter((_f, i) => first(i));
        let primary = global.display.get_primary_monitor();
        return found.map((f, i) => this._monitor(f.connector,
            global.display.get_monitor_geometry(f.index), f.index === primary && first(i)));
    }

    _monitor(connector, geometry, primary) {
        return {
            name:        connector,
            displayName: this._readEdidName(connector) || connector,
            width:       geometry.width,
            height:      geometry.height,
            x:           geometry.x,
            y:           geometry.y,
            primary,
        };
    }

    // Read the monitor's friendly name from /sys/class/drm/.../edid
    // (candidates and parsing in MonitorConfig.js, shared with configure.py).
    _readEdidName(connector) {
        for (let card = 0; card < 4; card++) {
            for (let cand of MonitorConfig.edidCandidates(connector)) {
                try {
                    let path = '/sys/class/drm/card' + card + '-' + cand + '/edid';
                    let [ok, data] = GLib.file_get_contents(path);
                    if (!ok || !data || data.length < 128) continue;
                    let name = MonitorConfig.parseEdidName(data);
                    if (name) return name;
                } catch(e) {}
            }
        }
        return null;
    }

    // A stable string describing the current topology: connector, EDID name,
    // geometry and primary flag of every monitor. Recomposing is only worth
    // doing when this changes, which keeps both the signal- and poll-driven
    // paths free of redundant compositing work.
    _topologySignature() {
        return this._monitors.map(m =>
            m.name + ':' + m.displayName + ':' +
            m.x + ',' + m.y + ',' + m.width + 'x' + m.height +
            (m.primary ? ':P' : '')
        ).join('|');
    }

    _startPolling() {
        this._stopPolling();
        if (!this._pollEnabled) return;
        let secs = Math.max(60, (this._pollMinutes || 30) * 60);
        // PRIORITY_DEFAULT_IDLE: this is a background sanity check, never urgent.
        this._pollId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT_IDLE, secs, () => {
                this._reconcile();
                return GLib.SOURCE_CONTINUE;
            });
    }

    _stopPolling() {
        if (this._pollId) {
            GLib.source_remove(this._pollId);
            this._pollId = null;
        }
    }

    // Re-query, and tell the applet about the first list, then only about changes.
    // Shared by every monitor signal and the periodic poll.
    _reconcile() {
        this._watchGdk();
        let monitors = this._query();
        // No monitor at all is a passing state (all off, or a change half done):
        // like a list that is not known, it keeps the one from before.
        if (!monitors || !monitors.length) return;
        this._monitors = monitors;
        let sig = this._topologySignature();
        if (this._known && sig === this._signature) return;
        this._signature = sig;
        if (this._known) {
            this._applet.onMonitorsChanged(this._monitors);
        } else {
            this._known = true;
            if (this._onReady) this._onReady(this._monitors);
        }
    }

    // 6.6: connected when there is a screen to connect to.
    _watchGdk() {
        if (this._wallpapers || this._gdkSignalId) return;
        this._gdkScreen = Gdk.Screen.get_default();
        if (this._gdkScreen)
            this._gdkSignalId = this._gdkScreen.connect('monitors-changed',
                () => this._reconcile());
    }
};
