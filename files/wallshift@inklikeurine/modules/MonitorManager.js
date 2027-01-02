// MonitorManager.js — Which monitors are connected, and what they are called.
//
// The connector name ("eDP-1", "HDMI-1") is the key of everything Wallshift
// saves per monitor.
//
// The names come from Cinnamon's wallpaper list (CinnamonBg, through
// BackgroundList), the geometry and the primary monitor from the window manager
// (global.display). The wallpaper list follows the window manager a moment later
// and says so with its own signal; until the two agree, the list from before is
// kept.
//
// Friendly names come from /sys/class/drm/.../edid. No subprocesses, no
// blocking library initialisation.
//
// Each monitor object has:
//   name:        connector name, e.g. "eDP-1", "HDMI-1"
//   displayName: EDID model name, e.g. "Acer CB272U" — falls back to `name`
//   width, height, x, y: geometry in Cinnamon's screen units (as global.get_pointer())
//   primary: true if this is the primary output

const GLib = imports.gi.GLib;
const Main = imports.ui.main;

const Extension = imports.ui.extension;
const Me = Extension.getCurrentExtension();
const MonitorConfig = Me.imports.modules.MonitorConfig;
const Utils         = Me.imports.modules.Utils;

var MonitorManager = class MonitorManager {

    // wallpapers: the BackgroundList, or null where Cinnamon's wallpaper library
    // is missing (then no monitor is ever reported).
    constructor(applet, wallpapers) {
        this._applet      = applet;
        this._wallpapers  = wallpapers || null;
        this._monitors    = [];
        this._known       = false;    // a list with at least one monitor has been read
        this._onReady     = null;
        this._signalId    = null;
        this._unwatch     = null;     // stops watching the wallpaper list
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
        else
            Utils.warn('Cinnamon\'s wallpaper list is not available, so the monitors are unknown');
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

    // Force an immediate re-detection — used by the manual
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

    // The monitors now, or null when that cannot be told yet (no wallpaper list,
    // or it has not caught up with the window manager).
    _query() {
        if (!this._wallpapers) return null;
        try {
            return this._queryCinnamon();
        } catch (e) {
            Utils.warn('Could not read the monitors: ' + e.message);
            return null;
        }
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
        // an index: on X11 each is listed, on Wayland one, as GDK lists them for
        // configure.py.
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
    // geometry and primary flag of every monitor. Setting the pictures again is only worth
    // doing when this changes, which keeps both the signal- and poll-driven
    // paths free of redundant wallpaper changes.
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
};
