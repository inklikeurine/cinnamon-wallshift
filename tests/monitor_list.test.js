// Where the monitor list comes from (0.4.0): the names from Cinnamon's wallpaper
// list, geometry and primary from the window manager. GDK is not asked: it is not
// there yet at a Wayland login.
// MonitorManager.js is evaluated the way Cinnamon's loader would, with stand-ins
// for the window manager and CinnamonBg; BackgroundList.js is the real one.
// Then: after a change, a monitor that never had a picture gets one.
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
const appletDir = ARGV[0];
imports.searchPath.unshift(ARGV[2] + '/support');
const L = imports.appletLoader;
const { WallshiftApplet, src, require } = L.load(T, appletDir);
const BL = require('./modules/BackgroundList');

// ── Stand-ins ──────────────────────────────────────────────────────────────────

class Signals {
    constructor() { this.handlers = new Map(); this.nextId = 1; }
    connect(sig, cb) { const id = this.nextId++; this.handlers.set(id, [sig, cb]); return id; }
    disconnect(id) { if (!this.handlers.delete(id)) throw new Error('no handler ' + id); }
    emit(sig) { for (const [s, cb] of [...this.handlers.values()]) if (s === sig) cb(this); }
}

const mon = (name, x, width, height, primary) => ({ name, x, y: 0, width, height, primary: !!primary });
const DP   = mon('DP-1', 0, 2560, 1440, true);
const HDMI = mon('HDMI-1', 2560, 1920, 1080);

// One machine: what the window manager and Cinnamon's wallpaper list each see
// right now. Each is changed on its own, as they are in Cinnamon.
function machine(o) {
    const m = {
        wm: o.wm || [],             // in the window manager's order
        list: o.list || [],         // the wallpaper list's entries: { connector, index, width, … }
        wayland: !!o.wayland,
        layout: new Signals(),
        bg: new Signals(),
        gdkAsked: 0,
    };
    m.Meta = {
        // Mirrored monitors are given the same `slot`: one place for both.
        MonitorManager: { get: () => ({ get_monitor_for_connector: c => {
            const found = m.wm.find(x => x.name === c);
            return found ? slots(m).indexOf(found.slot || found.name) : -1;
        } }) },
        is_wayland_compositor: () => m.wayland,
    };
    m.display = {
        get_n_monitors: () => slots(m).length,
        get_monitor_geometry: i => m.wm.find(x => (x.slot || x.name) === slots(m)[i]),
        get_primary_monitor: () => slots(m).indexOf(primarySlot(m)),
    };
    Object.assign(m.bg, {
        get_monitor_infos: () => m.list,
        get_n_items: () => 0,
        get_item: () => null,
        get_mode: () => 0,
    });
    m.Bg = { List: { new: () => m.bg }, Mode: { INDEPENDENT: 0, MIRROR: 1, SPANNED: 2 } };
    return m;
}
const slots = m => [...new Set(m.wm.map(x => x.slot || x.name))];
const primarySlot = m => { const p = m.wm.find(x => x.primary); return p && (p.slot || p.name); };

// The wallpaper list as Cinnamon would report this layout: left to right, with
// each monitor's place in the window manager's order. `scaled` divides the sizes,
// as it does on a 2× X11 screen (the positions stay in screen units).
function listOf(mons, scaled) {
    const order = [...new Set(mons.map(x => x.slot || x.name))];
    return mons.map(x => ({ connector: x.name, index: order.indexOf(x.slot || x.name), x: x.x, y: x.y,
                            width: x.width / (scaled || 1), height: x.height / (scaled || 1) }))
        .sort((a, b) => a.x - b.x);
}

function load(m) {
    globalThis.global.display = m.display;
    const fakeImports = {
        gi: new Proxy({}, { get: (_t, k) => {
            if (k === 'Gdk') m.gdkAsked++;
            return k === 'Meta' ? m.Meta : imports.gi[k];
        } }),
        ui: { main: { layoutManager: m.layout }, extension: require.extension },
    };
    return new Function('require', 'imports', "'use strict';" + T.readFile(appletDir + '/modules/MonitorManager.js') +
        '\n;return MonitorManager;')(require, fakeImports);
}

// A started MonitorManager and what it told the applet. noLibrary: CinnamonBg is
// missing. poll: with the periodic re-check.
function start(m, noLibrary, poll) {
    const MonitorManager = load(m);
    const told = { ready: [], changed: [] };
    const names = list => list.map(x => x.name);
    const wallpapers = noLibrary ? null : new BL.BackgroundList(m.Bg, 1);
    const manager = new MonitorManager({ onMonitorsChanged: list => told.changed.push(names(list)) }, wallpapers);
    manager.init(list => told.ready.push(names(list)), 30, !!poll);
    return { manager, told, wallpapers, seen: () => manager.getMonitors() };
}
const facts = list => list.map(x => [x.name, x.x, x.y, x.width, x.height, x.primary]);

// ── The list ───────────────────────────────────────────────────────────────────

T.run('Wayland login: no list yet; it loads, then takes the list', () => {
    const m = machine({ wm: [DP, HDMI], wayland: true });
    const s = start(m);
    T.eq(s.told.ready, [], 'nothing is known yet');
    T.eq(s.seen(), [], 'and nothing is made up');
    m.list = listOf([DP, HDMI]);
    m.bg.emit('monitors-changed');
    T.eq(s.told.ready, [['DP-1', 'HDMI-1']], 'ready, once, with the connector names');
    T.eq(facts(s.seen()), [['DP-1', 0, 0, 2560, 1440, true], ['HDMI-1', 2560, 0, 1920, 1080, false]]);
    T.eq(s.told.changed, [], 'the first list is not a change');
    T.eq(m.gdkAsked, 0, 'GDK is never asked');
    T.ok(src.includes('new MonitorManager(this, this._backgroundList)'), 'the applet hands the list over');
});

T.run('a list that is already loaded is ready at once', () => {
    const s = start(machine({ wm: [DP], list: listOf([DP]) }));
    T.eq(s.told.ready, [['DP-1']]);
});

T.run('plugged in, the new monitor is taken when the wallpaper list has it', () => {
    const m = machine({ wm: [DP], list: listOf([DP]) });
    const s = start(m);
    m.wm = [DP, HDMI];
    m.layout.emit('monitors-changed');          // Cinnamon announces; the list is still the old one
    T.eq(s.told.changed, [], 'not told half a list');
    m.list = listOf([DP, HDMI]);
    m.bg.emit('monitors-changed');
    T.eq(s.told.changed, [['DP-1', 'HDMI-1']]);
    m.layout.emit('monitors-changed');
    T.eq(s.told.changed.length, 1, 'nothing changed, nothing told');
});

T.run('unplugged, or the primary moved, the old list is not passed on', () => {
    const m = machine({ wm: [DP, HDMI], list: listOf([DP, HDMI]) });
    const s = start(m);
    const second = mon('HDMI-1', 0, 1920, 1080, true);
    m.wm = [second];                            // the primary unplugged
    m.layout.emit('monitors-changed');
    T.eq(s.told.changed, []);
    m.list = listOf([second]);
    m.bg.emit('monitors-changed');
    T.eq(s.told.changed, [['HDMI-1']]);
});

T.run('sizes are the window manager\'s, and the primary comes first', () => {
    const left = mon('HDMI-1', 0, 1920, 1080), main = mon('DP-1', 1920, 2560, 1440, true);
    const s = start(machine({ wm: [main, left], list: listOf([main, left], 2) }));
    T.eq(facts(s.seen()), [['DP-1', 1920, 0, 2560, 1440, true], ['HDMI-1', 0, 0, 1920, 1080, false]]);
});

T.run('mirrored monitors are both listed on X11, one on Wayland, as before', () => {
    const a = Object.assign({}, DP, { slot: 'one' }), b = Object.assign({}, DP, { name: 'HDMI-1', slot: 'one' });
    const x11 = start(machine({ wm: [a, b], list: listOf([a, b]) }));
    T.eq(facts(x11.seen()).map(f => [f[0], f[5]]), [['DP-1', true], ['HDMI-1', false]]);
    const wl = start(machine({ wm: [a, b], list: listOf([a, b]), wayland: true }));
    T.eq(facts(wl.seen()).map(f => [f[0], f[5]]), [['DP-1', true]]);
});

T.run('no monitor for a moment keeps the list; destroy releases every signal', () => {
    const m = machine({ wm: [DP], list: listOf([DP]) });
    const s = start(m);
    m.wm = []; m.list = [];
    m.layout.emit('monitors-changed');
    m.bg.emit('monitors-changed');
    s.manager.refresh();
    T.eq(s.seen().map(x => x.name), ['DP-1']);
    T.eq(s.told.changed, [['DP-1']], 'only Refresh Monitors spoke, with the list from before');
    s.manager.destroy();
    s.wallpapers.destroy();
    T.eq([m.layout.handlers.size, m.bg.handlers.size], [0, 0]);
});

T.run('removing the applet releases every signal, the wallpaper list let go first', () => {
    const m = machine({ wm: [DP], list: listOf([DP]) });
    const s = start(m);
    const a = Object.create(WallshiftApplet.prototype);
    a._poolGen = 0;
    a._backgroundList = s.wallpapers;
    a._monitorManager = s.manager;
    a._unregisterShortcuts = () => {};
    a._removedForGood = () => false;
    a.on_applet_removed_from_panel();         // the applet's own order
    T.eq([m.layout.handlers.size, m.bg.handlers.size], [0, 0]);
});

T.run('without Cinnamon\'s wallpaper library, starting throws nothing and reports no monitor', () => {
    const m = machine({ wm: [DP] });
    const s = start(m, true);
    m.layout.emit('monitors-changed');
    s.manager.refresh();
    T.eq([s.told.ready, s.seen(), m.gdkAsked], [[], [], 0]);
    s.manager.destroy();
    T.eq(m.layout.handlers.size, 0);
});

// ── The list behind the window manager ─────────────────────────────────────────

T.run('a list with a monitor at another place than the window manager\'s is not taken', () => {
    const m = machine({ wm: [DP, HDMI], list: listOf([DP, HDMI]) });
    const s = start(m);
    m.wm = [HDMI, DP];                          // same monitors, their places swapped
    m.layout.emit('monitors-changed');
    T.eq(s.told.changed, [], 'the list is from before');
    m.list = listOf([HDMI, DP]);
    m.bg.emit('monitors-changed');
    T.eq(s.told.changed.length, 1);
});

T.run('a list that has not named every monitor yet is not taken', () => {
    const m = machine({ wm: [DP, HDMI], list: listOf([DP]) });
    const s = start(m);
    T.eq([s.told.ready, s.seen()], [[], []]);
    m.list = listOf([DP, HDMI]);
    m.bg.emit('monitors-changed');
    T.eq(s.told.ready, [['DP-1', 'HDMI-1']]);
});

T.run('Refresh Monitors before the first list reads it, and reports no change', () => {
    const m = machine({ wm: [DP], wayland: true });
    const s = start(m);
    s.manager.refresh();
    T.eq([s.told.ready, s.told.changed], [[], []], 'nothing to report yet');
    m.list = listOf([DP]);                      // loaded, its signal not seen
    s.manager.refresh();
    T.eq([s.told.ready, s.told.changed], [[['DP-1']], []]);
});

T.run('the periodic re-check takes a change no signal told of', () => {
    const GLib = imports.gi.GLib;
    const real = GLib.timeout_add_seconds;
    let check = null;
    GLib.timeout_add_seconds = (priority, secs, fn) => {
        check = fn;
        return real(priority, secs, fn);
    };
    const m = machine({ wm: [DP], list: listOf([DP]) });
    let s;
    try { s = start(m, false, true); } finally { GLib.timeout_add_seconds = real; }
    T.ok(check, 'a re-check is set up');
    m.wm = [DP, HDMI];
    m.list = listOf([DP, HDMI]);
    if (check) T.eq(check(), GLib.SOURCE_CONTINUE, 'and it goes on');
    T.eq(s.told.changed, [['DP-1', 'HDMI-1']]);
    s.manager.destroy();
});

// ── A monitor that never had a picture ─────────────────────────────────────────

// An applet after a monitor change: DP-1 has a saved picture, HDMI-1 has none.
function changed(opts) {
    const a = Object.create(WallshiftApplet.prototype);
    const current = { 'DP-1': '/w/saved.jpg' };
    a._syncMode = !!opts.sync;
    a._monitorConfig = { monitors: opts.config || {} };
    a._globalFolder = '/w';
    a._stateManager = {
        getMonitorRecord: n => (current[n] ? { currentImage: current[n] } : null),
        isMonitorPaused: n => (opts.paused || []).includes(n),
    };
    const pool = path => ({ next: () => path });
    a._imagePools = new Map([['DP-1', pool('/w/next.jpg')], ['HDMI-1', pool('/w/first.jpg')]]);
    a._syncPool = opts.sync ? pool('/w/sync.jpg') : null;
    a._setupImagePools = done => done();
    a._restoreAssignments = () => ({ 'DP-1': { path: '/w/saved.jpg', scaling: 'zoom' } });
    a._changeWallpaper = () => { a.advanced = true; };
    a._applyImages = (_m, assignments, isNew, images) => {
        a.composed = { paths: Object.keys(assignments).map(n => [n, assignments[n].path]), isNew, images };
    };
    a.onMonitorsChanged([{ name: 'DP-1' }, { name: 'HDMI-1' }]);
    return a;
}

T.run('a new monitor gets a picture; the others keep theirs', () => {
    const a = changed({});
    T.eq(a.composed.paths, [['DP-1', '/w/saved.jpg'], ['HDMI-1', '/w/first.jpg']]);
    T.ok(a.composed.isNew, 'and it is recorded');
    T.eq(a.composed.images, { 'DP-1': '/w/saved.jpg', 'HDMI-1': '/w/first.jpg' });
    T.ok(!a.advanced, 'nothing is rotated');
});

T.run('in Sync mode the new monitor shows what the others show', () => {
    T.eq(changed({ sync: true }).composed.paths, [['DP-1', '/w/saved.jpg'], ['HDMI-1', '/w/saved.jpg']]);
});

T.run('a paused or switched-off new monitor is left as it is', () => {
    for (const opts of [{ paused: ['HDMI-1'] }, { config: { 'HDMI-1': { enabled: false } } }]) {
        const a = changed(opts);
        T.eq(a.composed.paths, [['DP-1', '/w/saved.jpg']]);
        T.ok(!a.composed.isNew, 'no change to record');
    }
});

T.exit();
