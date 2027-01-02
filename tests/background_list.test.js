// Cinnamon wallpapers (0.4.0, Q6): each monitor gets its own original image and
// fit through Cinnamon's wallpaper library (CinnamonBg), in its
// one-entry-per-monitor mode.
//
// The library is replaced here by a stand-in that behaves as the real one did in
// the Mint 27 VM: empty until Cinnamon reports the monitors, a mode switch that
// rebuilds the list later, one entry per monitor, and two ways to save.
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
const GLib = imports.gi.GLib;
const appletDir = ARGV[0];
imports.searchPath.unshift(ARGV[2] + '/support');
const L = imports.appletLoader;
const { WallshiftApplet, src, require } = L.load(T, appletDir);
const BL = require('./modules/BackgroundList');

function wait(ms) {
    const loop = new GLib.MainLoop(null, false);
    GLib.timeout_add(GLib.PRIORITY_LOW, ms, () => { loop.quit(); return GLib.SOURCE_REMOVE; });
    loop.run();
}

// ── A stand-in for CinnamonBg ──────────────────────────────────────────────────

const Mode = { INDEPENDENT: 0, MIRROR: 1, SPANNED: 2 };

class FakeItem {
    constructor(connector, uri, options) {
        this.connector = connector;
        this.picture_uri = uri;
        this.picture_options = options;
    }
}

// connectors: the monitors Cinnamon reports, left to right.
// mode: the background mode the user had. Nothing is loaded until load().
function fakeBg(connectors, mode) {
    const lists = [];
    class List {
        static new() { const l = new List(); lists.push(l); return l; }
        constructor() {
            this.connectors = connectors.slice();
            this.mode = mode;
            this.loaded = false;
            this.items = [];
            this.writes = [];          // what was written to the settings, in order
            this.handlers = new Map();
            this.nextId = 1;
        }
        connect(sig, cb) { const id = this.nextId++; this.handlers.set(id, [sig, cb]); return id; }
        disconnect(id) { if (!this.handlers.delete(id)) throw new Error('no handler ' + id); }
        emit(sig) { for (const [s, cb] of [...this.handlers.values()]) if (s === sig) cb(this); }
        get_monitor_infos() { return this.loaded ? this.connectors.map(c => ({ connector: c })) : []; }
        get_n_items() { return this.items.length; }
        get_item(i) { return this.items[i] || null; }
        get_mode() { return this.mode; }
        set_mode(m) { this.writes.push('mode ' + m); this.mode = m; this.items = []; }   // rebuilt later
        save() { this.writes.push('save'); }
        save_pictures() { this.writes.push('save_pictures'); }

        // Test controls: what Cinnamon does on its own, later.
        load() {
            this.loaded = true;
            this.rebuild('file:///old/user.jpg', 'zoom');
            this.emit('monitors-changed');
        }
        rebuild(uri, options) {
            const first = this.items[0] || new FakeItem(null, uri, options);
            this.items = this.mode === Mode.INDEPENDENT
                ? this.connectors.map((c, i) => this.items[i] && this.items[i].connector === c
                    ? this.items[i] : new FakeItem(c, first.picture_uri, first.picture_options))
                : [new FakeItem(null, first.picture_uri, first.picture_options)];
            this.emit('config-changed');
        }
        plug(connector) {
            this.connectors.push(connector);
            this.rebuild();
            this.emit('monitors-changed');
        }
    }
    return { Mode, List, lists };
}

const MONS = [{ name: 'DP-1' }, { name: 'HDMI-1' }];
const asgn = (one, two, scaling) => {
    const a = {};
    if (one) a['DP-1'] = { path: one, scaling: scaling || 'zoom' };
    if (two) a['HDMI-1'] = { path: two, scaling: scaling || 'zoom' };
    return a;
};
const shown = l => l.items.map(i => [i.connector, i.picture_uri, i.picture_options]);

// ── The list on its own ────────────────────────────────────────────────────────

T.run('the wallpaper library is found where Cinnamon has it, and asking never throws (Q6)', () => {
    let found;
    try { found = imports.gi.CinnamonBg; } catch (e) { found = null; }
    T.ok(BL.findLibrary() === found, 'the library when Cinnamon has it, otherwise null');
});

T.run('each monitor gets its own original file and fit, once Cinnamon has listed the monitors (Q6)', () => {
    const Bg = fakeBg(['DP-1', 'HDMI-1'], Mode.INDEPENDENT);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    const results = [];
    bl.apply(MONS, asgn('/w/red.jpg', '/w/green photo.png', 'fit'), err => results.push(err));
    T.eq(results, [], 'waits while the list is still empty');
    T.eq(l.writes, [], 'and writes nothing yet');
    l.load();
    T.eq(shown(l), [['DP-1', 'file:///w/red.jpg', 'scaled'], ['HDMI-1', 'file:///w/green%20photo.png', 'scaled']],
        'the original files, as file URIs, with Cinnamon\'s name for the fit');
    T.eq(l.writes, ['save'], 'the first change of the session writes the whole list');
    T.eq(results, [null], 'then reports success');
    bl.destroy();
});

T.run('a shared (mirror) wallpaper is switched to one per monitor before any picture is set (Q6)', () => {
    const Bg = fakeBg(['DP-1', 'HDMI-1'], Mode.MIRROR);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    l.load();
    const results = [];
    bl.apply(MONS, asgn('/w/a.jpg', '/w/b.jpg'), err => results.push(err));
    T.eq(l.writes, ['mode ' + Mode.INDEPENDENT], 'the mode is switched');
    T.eq(results, [], 'and the pictures wait for the list to rebuild');
    l.rebuild();
    T.eq(shown(l).map(s => s.slice(0, 2)), [['DP-1', 'file:///w/a.jpg'], ['HDMI-1', 'file:///w/b.jpg']]);
    T.eq(l.writes, ['mode ' + Mode.INDEPENDENT, 'save'], 'then the whole list is written once');
    T.eq(results, [null]);
    bl.destroy();
});

T.run('a rotation writes only the pictures; a new fit writes the list; no change writes nothing (Q6)', () => {
    const Bg = fakeBg(['DP-1', 'HDMI-1'], Mode.INDEPENDENT);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    l.load();
    bl.apply(MONS, asgn('/w/a.jpg', '/w/b.jpg'), () => {});
    l.writes = [];
    bl.apply(MONS, asgn('/w/c.jpg', '/w/b.jpg'), () => {});
    T.eq(l.writes, ['save_pictures'], 'a new picture: only the pictures are written');
    bl.apply(MONS, asgn('/w/c.jpg', '/w/b.jpg'), () => {});
    T.eq(l.writes, ['save_pictures'], 'the same pictures again: nothing written');
    bl.apply(MONS, asgn('/w/c.jpg', '/w/b.jpg', 'tile'), () => {});
    T.eq(l.writes, ['save_pictures', 'save'], 'a new fit: the whole list');
    T.eq(l.items[0].picture_options, 'wallpaper');
    bl.destroy();
});

T.run('a monitor without an image from Wallshift keeps its own picture (Q6, Q7)', () => {
    const Bg = fakeBg(['DP-1', 'HDMI-1'], Mode.INDEPENDENT);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    l.load();
    bl.apply(MONS, asgn('/w/a.jpg', null), () => {});
    T.eq(shown(l)[1], ['HDMI-1', 'file:///old/user.jpg', 'zoom'], 'HDMI-1 untouched');
    bl.destroy();
});

T.run('changes asked for while the list loads are joined, and every caller hears back (Q6)', () => {
    const Bg = fakeBg(['DP-1', 'HDMI-1'], Mode.INDEPENDENT);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    const results = [];
    bl.apply(MONS, asgn('/w/a.jpg', '/w/b.jpg'), err => results.push(['first', err]));
    bl.apply(MONS, asgn('/w/c.jpg', null), err => results.push(['second', err]));
    l.load();
    T.eq(shown(l).map(s => s[1]), ['file:///w/c.jpg', 'file:///w/b.jpg'], 'the newer image wins where both set one');
    T.eq(results, [['first', null], ['second', null]]);
    bl.destroy();
});

T.run('a monitor plugged in before Cinnamon lists it gets its image once it is listed (Q6)', () => {
    const Bg = fakeBg(['DP-1'], Mode.INDEPENDENT);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    l.load();
    const results = [];
    bl.apply(MONS, asgn('/w/a.jpg', '/w/b.jpg'), err => results.push(err));
    T.eq(results, [null], 'the monitor Cinnamon has is set now');
    l.plug('HDMI-1');
    T.eq(shown(l).map(s => s.slice(0, 2)), [['DP-1', 'file:///w/a.jpg'], ['HDMI-1', 'file:///w/b.jpg']]);
    T.eq(l.writes[l.writes.length - 1], 'save', 'the new monitor\'s entry is written in full');
    bl.destroy();
});

T.run('none of Wallshift\'s monitors in Cinnamon\'s list is reported as a failure (Q6)', () => {
    const Bg = fakeBg(['Virtual-1'], Mode.INDEPENDENT);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    l.load();
    const results = [];
    bl.apply(MONS, asgn('/w/a.jpg', '/w/b.jpg'), err => results.push(err && err.message));
    T.eq(results, ['none of the monitors is in Cinnamon\'s wallpaper list']);
    T.eq(l.writes, [], 'nothing written');
    bl.destroy();
});

T.run('a list that never loads fails the change instead of waiting for ever (Q6)', () => {
    const Bg = fakeBg(['DP-1'], Mode.INDEPENDENT);
    const bl = new BL.BackgroundList(Bg, 1);
    const results = [];
    bl.apply(MONS, asgn('/w/a.jpg', null), err => results.push(err && err.message));
    wait(2500);   // a 1-second GLib timer fires within 2 s
    T.eq(results, ['Cinnamon\'s wallpaper list did not load']);
    bl.destroy();
});

T.run('destroy() disconnects from the list and stops the wait (Q6)', () => {
    const Bg = fakeBg(['DP-1'], Mode.INDEPENDENT);
    const bl = new BL.BackgroundList(Bg, 1);
    const l = Bg.lists[0];
    const results = [];
    bl.apply(MONS, asgn('/w/a.jpg', null), err => results.push(err));
    T.ok(l.handlers.size > 0, 'listening while running');
    bl.destroy();
    T.eq(l.handlers.size, 0, 'no signal left connected');
    wait(2500);   // a 1-second GLib timer fires within 2 s
    T.eq(results, [], 'the wait timer is gone too');
});

// ── The applet ─────────────────────────────────────────────────────────────────

function fakeApplet(backgroundList) {
    const a = Object.create(WallshiftApplet.prototype);
    const current = {};
    a._destroyed = false;
    a._historyPosition = 0;
    a._showNotifications = false;
    a._backgroundList = backgroundList;
    a._monitorConfig = { monitors: {} };
    a._stateManager = {
        isMonitorPaused: () => false,
        getMonitorRecord: name => ({ currentImage: current[name] }),
        setMonitorCurrentImage: (n, p) => { current[n] = p; },
        pushHistory() { a.pushed = true; }, save() {},
    };
    a._carouselManager = { onWallpaperChanged(n, p) { (a.carousel = a.carousel || []).push([n, p]); } };
    a._updateTooltip = () => {};
    a._checkPending = () => { a.checked = true; };
    a.current = current;
    return a;
}

T.run('on Cinnamon 6.8 a wallpaper change goes through the per-monitor list (Q6)', () => {
    const Bg = fakeBg(['DP-1', 'HDMI-1'], Mode.INDEPENDENT);
    const bl = new BL.BackgroundList(Bg);
    Bg.lists[0].load();
    const a = fakeApplet(bl);
    a._applyImages(MONS, asgn('/w/a.jpg', '/w/b.jpg'), true, { 'DP-1': '/w/a.jpg', 'HDMI-1': '/w/b.jpg' });
    T.ok(!src.includes('org.cinnamon.desktop.background'),
        'the applet does not write the desktop-wide wallpaper keys (6.8 turns them into one shared picture)');
    T.eq(shown(Bg.lists[0]).map(s => s[1]), ['file:///w/a.jpg', 'file:///w/b.jpg']);
    T.eq(a.current, { 'DP-1': '/w/a.jpg', 'HDMI-1': '/w/b.jpg' }, 'each monitor\'s image is remembered');
    T.eq(a.carousel, [['DP-1', '/w/a.jpg'], ['HDMI-1', '/w/b.jpg']], 'and the carousel told');
    T.ok(a.pushed, 'history recorded');
    T.eq(a._changeInProgress, false, 'ready for the next change');
    T.ok(a.checked, 'a change that waited meanwhile is run');
    bl.destroy();
});

T.run('on Cinnamon 6.8 a failed change is logged and the applet stays ready (Q6)', () => {
    const a = fakeApplet({ apply: (m, as, cb) => cb(new Error('boom')) });
    a._applyImages(MONS, asgn('/w/a.jpg', null), true, { 'DP-1': '/w/a.jpg' });
    T.eq(a.current, {}, 'nothing remembered');
    T.eq(a._changeInProgress, false);
    T.ok(a.checked);
});

T.run('without Cinnamon\'s wallpaper library a change warns once, and nothing is left in progress', () => {
    const Utils = require('./modules/Utils');
    const warn = Utils.warn, warnings = [];
    Utils.warn = m => warnings.push(m);
    const a = fakeApplet(null);
    try {
        a._applyImages(MONS, asgn('/w/a.jpg', null), true, { 'DP-1': '/w/a.jpg' });
        a._applyImages(MONS, asgn('/w/b.jpg', null), true, { 'DP-1': '/w/b.jpg' });
    } finally {
        Utils.warn = warn;
    }
    T.eq(warnings.length, 1, 'one warning: ' + warnings);
    T.ok(!a._changeInProgress, 'not stuck in progress');
    T.eq([a.current, !!a.pushed], [{}, false], 'nothing remembered');
});

T.run('removing the applet releases the 6.8 wallpaper list (Q6)', () => {
    const Bg = fakeBg(['DP-1'], Mode.INDEPENDENT);
    const bl = new BL.BackgroundList(Bg);
    const a = fakeApplet(bl);
    a._timerId = null;
    a._carouselManager = null;     // only the wallpaper list is under test here
    a._stateManager = null;
    a.on_applet_removed_from_panel(false);
    T.eq(a._backgroundList, null);
    T.eq(Bg.lists[0].handlers.size, 0, 'its signals disconnected');
});

T.exit();
