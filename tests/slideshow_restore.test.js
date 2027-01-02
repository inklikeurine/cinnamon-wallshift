// Removing Wallshift puts Cinnamon's slideshow back (0.4.0, Q8): only what Wallshift
// switched off (Q7), exactly as it was, and only when Wallshift is removed for good,
// never on a reload or an update. What was switched off is kept in a small record in
// Wallshift's own saved data (state.json) from the moment of takeover.
//
// CinnamonBg is replaced by a stand-in that behaves as the real one did in the Mint 27
// VM (2026-12-20): the mirror entry has no connector, a mode switch rebuilds the list
// later and copies the slideshow switch to every entry, set_mode() writes the key at
// once and save() writes every entry. GSettings runs in memory here.
imports.gi.GLib.setenv('GSETTINGS_BACKEND', 'memory', true);   // before any Gio.Settings: never the real desktop
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
const appletDir = ARGV[0];
imports.searchPath.unshift(ARGV[2] + '/support');
const L = imports.appletLoader;
const { notified } = L;
const { WallshiftApplet, require } = L.load(T, appletDir);
const BL = require('./modules/BackgroundList');
const Slideshow = require('./modules/Slideshow');
const StateManager = require('./modules/StateManager').StateManager;

const Mode = { INDEPENDENT: 0, MIRROR: 1, SPANNED: 2 };
const UUID = 'wallshift@inklikeurine';

class FakeItem {
    constructor(connector, uri, options, slideshow) {
        this.connector = connector;
        this.picture_uri = uri;
        this.picture_options = options;
        this.slideshow = slideshow;
    }
}

// connectors: the monitors Cinnamon reports. mode: the mode the user had. slideshow:
// per connector (an object), or one boolean for every entry.
function fakeBg(connectors, mode, slideshow) {
    const lists = [];
    const on = c => typeof slideshow === 'object' ? !!slideshow[c] : !!slideshow;
    class List {
        static new() { const l = new List(); lists.push(l); return l; }
        constructor() {
            this.connectors = connectors.slice();
            this.mode = mode;
            this.items = [];
            this.loaded = false;
            this.writes = [];          // 'save', 'mode N', in the order they were made
            this.saved = [];           // [connector, slideshow, picture] of every entry, at each save()
            this.handlers = new Map();
            this.nextId = 1;
            this.failSave = false;
        }
        connect(sig, cb) { const id = this.nextId++; this.handlers.set(id, [sig, cb]); return id; }
        disconnect(id) { if (!this.handlers.delete(id)) throw new Error('no handler ' + id); }
        emit(sig) { for (const [s, cb] of [...this.handlers.values()]) if (s === sig) cb(this); }
        get_monitor_infos() { return this.loaded ? this.connectors.map(c => ({ connector: c })) : []; }
        get_n_items() { return this.items.length; }
        get_item(i) { return this.items[i] || null; }
        get_mode() { return this.mode; }
        set_mode(m) { this.writes.push('mode ' + m); this.mode = m; this.items = []; }
        save() {
            if (this.failSave) throw new Error('disk full');
            this.writes.push('save');
            this.saved.push(this.items.map(i => [i.connector, i.slideshow, i.picture_uri]));
        }
        save_pictures() { this.writes.push('save_pictures'); }
        load() { this.loaded = true; this.rebuild(); this.emit('monitors-changed'); }
        rebuild() {
            const first = this.items[0] || new FakeItem(null, 'file:///old/user.jpg', 'zoom', true);
            this.items = this.mode === Mode.INDEPENDENT
                ? this.connectors.map(c => new FakeItem(c, first.picture_uri, first.picture_options,
                    this.items.length ? first.slideshow : on(c)))
                : [new FakeItem(null, first.picture_uri, first.picture_options, on(this.connectors[0]))];
            this.emit('config-changed');
        }
        userTurnsSlideshow(connector, v) {
            this.items.find(i => i.connector === connector).slideshow = v;
            this.emit('config-changed');
        }
    }
    return { Mode, List, lists };
}

const MONS = [{ name: 'DP-1' }, { name: 'HDMI-1' }];
const asgn = (one, two) => ({ 'DP-1': { path: one, scaling: 'zoom' }, 'HDMI-1': { path: two, scaling: 'zoom' } });
const shown = l => l.items.map(i => [i.connector, i.slideshow, i.picture_uri]);

// ── The record ─────────────────────────────────────────────────────────────────

T.run('a record read back is made safe: anything odd is no record at all (Q8)', () => {
    const good = { kind: 'list', mode: 'mirror', monitors: ['DP-1', 'HDMI-1'] };
    T.eq(Slideshow.cleanRecord(good), good);
    T.eq(Slideshow.cleanRecord({ kind: 'list', monitors: ['DP-1', 'DP-1', '', 7, null, 'HDMI-1'], mode: 'independent' }),
        { kind: 'list', mode: null, monitors: ['DP-1', 'HDMI-1'] },
        'duplicates and non-names are dropped; a mode that is not mirror or spanned is no mode');
    for (const junk of [null, undefined, 0, 1, 'list', true, [], [{ kind: 'list' }], {}, { kind: 'list' },
                        { kind: 'list', monitors: [] }, { kind: 'list', monitors: 'DP-1' }, { kind: 'list', monitors: [1, 2] },
                        { kind: 'listt', monitors: ['DP-1'] }, { kind: 'list', monitors: { 0: 'DP-1' } },
                        { kind: 'switch' }])
        T.eq(Slideshow.cleanRecord(junk), null, JSON.stringify(junk) + ' is nothing');
});

T.run('the record grows with each takeover and shrinks when the user takes a monitor back (Q8)', () => {
    const one = Slideshow.addToRecord(null, ['DP-1'], 'mirror');
    T.eq(one, { kind: 'list', mode: 'mirror', monitors: ['DP-1'] });
    const two = Slideshow.addToRecord(one, ['HDMI-1', 'DP-1'], null);
    T.eq(two, { kind: 'list', mode: 'mirror', monitors: ['DP-1', 'HDMI-1'] },
        'a later takeover keeps the mode that was recorded, and adds the monitor once');
    T.eq(Slideshow.addToRecord(null, ['DP-1'], null).mode, null, 'no mode change, no mode');
    T.eq(Slideshow.addToRecord(null, ['DP-1'], 'independent').mode, null, 'independent is not a mode to go back to');
    T.eq(Slideshow.dropFromRecord(two, ['DP-1']), { kind: 'list', mode: null, monitors: ['HDMI-1'] },
        'the user\'s own choice of a monitor: the mode is left alone too');
    T.eq(Slideshow.dropFromRecord(two, ['DP-1', 'HDMI-1']), null, 'nothing left: no record, and no mode either');
    T.eq(two.monitors, ['DP-1', 'HDMI-1'], 'the record it was given is not changed');
});

T.run('the record is kept in state.json, read back defensively (Q8)', () => {
    const dir = T.tmpDir('restore-state');
    const sm = new StateManager(dir);
    sm.load();
    T.eq(sm.getSlideshowRestore(), null, 'none to start with');
    sm.setSlideshowRestore({ kind: 'list', mode: 'spanned', monitors: ['DP-1'] });
    const copy = sm.getSlideshowRestore();
    copy.monitors.push('HDMI-1');
    T.eq(sm.getSlideshowRestore().monitors, ['DP-1'], 'what is handed out is a copy');
    sm.saveSync();
    const again = new StateManager(dir);
    again.load();
    T.eq(again.getSlideshowRestore(), { kind: 'list', mode: 'spanned', monitors: ['DP-1'] }, 'it survives a restart');
    again.setSlideshowRestore(null);
    again.saveSync();
    const last = new StateManager(dir);
    last.load();
    T.eq(last.getSlideshowRestore(), null, 'forgotten');
    for (const junk of ['"list"', '7', 'true', '[1,2]', '{"kind":"list"}'])
        for (const dir2 of [T.tmpDir('restore-junk')]) {
            T.writeFile(dir2 + '/state.json', '{"version":1,"slideshowRestore":' + junk + '}');
            const j = new StateManager(dir2);
            j.load();
            T.eq(Slideshow.cleanRecord(j.getSlideshowRestore()), null, 'junk ' + junk + ' restores nothing');
        }
    const old = T.tmpDir('restore-old');
    T.writeFile(old + '/state.json', '{"version":1,"paused":true}');
    const o = new StateManager(old);
    o.load();
    T.eq([o.isPaused(), o.getSlideshowRestore()], [true, null], 'a state.json from before this has no record');
});

// ── The wallpaper list ─────────────────────────────────────────────────────────

T.run('the mode the user had is handed on with the takeover, only when the same change left it (Q8)', () => {
    for (const [mode, name] of [[Mode.MIRROR, 'mirror'], [Mode.SPANNED, 'spanned'], [Mode.INDEPENDENT, null]]) {
        const Bg = fakeBg(['DP-1', 'HDMI-1'], mode, true);
        const bl = new BL.BackgroundList(Bg);
        const l = Bg.lists[0];
        const off = [];
        bl.onSlideshowOff = (c, m) => off.push([c, m]);
        l.load();
        bl.apply(MONS, asgn('/w/a.jpg', '/w/b.jpg'), () => {}, ['DP-1', 'HDMI-1']);
        l.rebuild();
        T.eq(off, [[['DP-1', 'HDMI-1'], name]], 'from mode ' + mode);
        bl.destroy();
    }
});

T.run('a later takeover, with the mode independent already, hands on no mode (Q8)', () => {
    const Bg = fakeBg(['DP-1', 'HDMI-1'], Mode.INDEPENDENT, false);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    const off = [];
    bl.onSlideshowOff = (c, m) => off.push([c, m]);
    l.load();
    bl.apply(MONS, asgn('/w/a.jpg', '/w/b.jpg'), () => {}, ['DP-1']);
    l.userTurnsSlideshow('HDMI-1', true);
    bl.apply(MONS, asgn('/w/a.jpg', '/w/b.jpg'), () => {}, ['DP-1', 'HDMI-1']);
    T.eq(off, [[['HDMI-1'], null]]);
    bl.destroy();
});

function readyList(slideshow, mode) {
    const Bg = fakeBg(['DP-1', 'HDMI-1'], mode === undefined ? Mode.INDEPENDENT : mode, slideshow);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    l.load();
    return { Bg, bl, l };
}

T.run('restoring turns the slideshow back on where it was turned off, and touches nothing else (Q8)', () => {
    const { bl, l } = readyList({ 'DP-1': false, 'HDMI-1': false });
    l.items[0].picture_uri = 'file:///w/a.jpg';
    l.items[1].picture_uri = 'file:///w/b.jpg';
    l.writes.length = 0;
    T.eq(bl.restoreSlideshow(['DP-1', 'HDMI-1'], null), ['DP-1', 'HDMI-1']);
    T.eq(shown(l), [['DP-1', true, 'file:///w/a.jpg'], ['HDMI-1', true, 'file:///w/b.jpg']],
        'the switches are on; the pictures stay as Wallshift left them (Cinnamon picks the next one)');
    T.eq(l.writes, ['save'], 'one save, and no mode switch');
    bl.destroy();
});

T.run('only the monitors in the record get their slideshow back (Q8)', () => {
    const { bl, l } = readyList(false);
    T.eq(bl.restoreSlideshow(['HDMI-1'], null), ['HDMI-1']);
    T.eq(l.items.map(i => i.slideshow), [false, true], 'the other monitor was never ours to switch');
    bl.destroy();
});

T.run('a monitor unplugged since, or one the slideshow is on for already, is not touched; nothing to do is no write (Q8)', () => {
    const { bl, l } = readyList({ 'DP-1': true, 'HDMI-1': false });
    l.writes.length = 0;
    T.eq(bl.restoreSlideshow(['DP-1', 'DP-2'], 'mirror'), [],
        'DP-1 has its slideshow on again (the user), DP-2 is not connected');
    T.eq(l.writes, [], 'no save, and the mode stays: nothing was restored');
    T.eq(bl.restoreSlideshow(['DP-2', 'HDMI-1'], null), ['HDMI-1'], 'a missing monitor does not stop the others');
    T.eq(l.items.map(i => i.slideshow), [true, true]);
    T.eq(l.writes, ['save']);
    bl.destroy();
});

T.run('the mode the user had comes back after the entries are saved (Q8)', () => {
    for (const [name, mode] of [['mirror', Mode.MIRROR], ['spanned', Mode.SPANNED]]) {
        const { bl, l } = readyList(false);
        l.writes.length = 0;
        T.eq(bl.restoreSlideshow(['DP-1', 'HDMI-1'], name), ['DP-1', 'HDMI-1']);
        T.eq(l.writes, ['save', 'mode ' + mode], name + ': the switches are saved first, then the mode is written');
        T.eq(l.saved[0].map(s => s[1]), [true, true], 'with the slideshow on in what was saved');
        bl.destroy();
    }
});

T.run('a mode that is not one to go back to is ignored; so is a list the user has put in another mode (Q8)', () => {
    for (const odd of ['independent', 'bogus', '', 3, null, undefined, {}]) {
        const { bl, l } = readyList(false);
        l.writes.length = 0;
        bl.restoreSlideshow(['DP-1'], odd);
        T.eq(l.writes, ['save'], JSON.stringify(odd) + ': the mode stays');
        bl.destroy();
    }
    const { bl, l } = readyList(false, Mode.MIRROR);
    l.writes.length = 0;
    T.eq(bl.restoreSlideshow(['DP-1', 'HDMI-1'], 'mirror'), [], 'the user is in mirror mode on their own: that is theirs');
    T.eq(l.writes, [], 'nothing written');
    bl.destroy();
});

T.run('restoring never throws and does nothing when the list is not loaded or the record is odd (Q8)', () => {
    const Bg = fakeBg(['DP-1'], Mode.INDEPENDENT, false);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    T.eq(bl.restoreSlideshow(['DP-1'], null), [], 'not loaded yet');
    l.load();
    for (const odd of [null, undefined, 'DP-1', 5, {}]) T.eq(bl.restoreSlideshow(odd, null), [], JSON.stringify(odd));
    l.writes.length = 0;
    l.failSave = true;
    T.eq(bl.restoreSlideshow(['DP-1'], 'mirror'), [], 'a save that fails is not an error: nothing is reported done... ');
    T.ok(!l.writes.includes('mode ' + Mode.MIRROR), '...and the mode is not written after a save that failed');
    bl.destroy();
    T.eq(bl.restoreSlideshow(['DP-1'], null), [], 'after destroy()');
});

// ── The applet ─────────────────────────────────────────────────────────────────

const AMONS = [
    { name: 'DP-1',   displayName: 'ACME 27Q' },
    { name: 'HDMI-1', displayName: 'Contoso U32' },
];

// What Cinnamon's list of applets on the panels says (global.settings enabled-applets).
function panels(entries, panelsEnabled) {
    const lists = { 'enabled-applets': entries, 'panels-enabled': panelsEnabled || ['1:0:bottom'] };
    globalThis.global.settings = { get_strv: key => { if (!(key in lists)) throw new Error(key); return lists[key]; } };
}
const ON_PANEL = ['panel1:left:0:menu@cinnamon.org:0', 'panel1:right:2:' + UUID + ':7'];
const OFF_PANEL = ['panel1:left:0:menu@cinnamon.org:0', 'panel1:right:2:other@example:7'];

// A Wallshift: the real state manager and wallpaper list on the
// stand-in library, wired as the constructor wires them.
function applet(opts) {
    opts = opts || {};
    const Bg = fakeBg(['DP-1', 'HDMI-1'], opts.mode === undefined ? Mode.MIRROR : opts.mode, opts.slideshow === undefined ? true : opts.slideshow);
    const bl = new BL.BackgroundList(Bg);
    const a = Object.create(WallshiftApplet.prototype);
    a._uuid = UUID;
    a._metadata = { uuid: UUID };
    a._destroyed = false;
    a._timerId = null;
    a._carouselManager = null;
    a._stateDir = opts.dir || T.tmpDir('restore-applet');
    a._stateManager = new StateManager(a._stateDir);
    a._stateManager.load();
    a._monitorManager = { getMonitors: () => AMONS, destroy() {} };
    a._monitorConfig = { monitors: {} };
    a._globalFolder = '/w';
    a._syncMode = false;
    a._backgroundList = bl;
    bl.managedNow = () => a._managedNames(AMONS);
    bl.onSlideshowOff = (names, mode) => a._onSlideshowOff(names, mode);
    bl.onSlideshowOn  = names => a._onSlideshowOn(names);
    a._updateTooltip = () => {};
    a.list = Bg.lists[0];      // not loaded yet: Cinnamon reports the monitors about a second after the list is made
    return a;
}
// The first change waits for the list, as it does on start-up; the mode switch rebuilds the list.
const takeOver = a => {
    a._backgroundList.apply(AMONS, asgn('/w/a.jpg', '/w/b.jpg'), () => {}, ['DP-1', 'HDMI-1']);
    a.list.load();
    if (a.list.writes.some(w => w.startsWith('mode'))) a.list.rebuild();
};

T.run('the takeover is remembered, with the mode the user had (Q8)', () => {
    const a = applet();
    T.eq(a._stateManager.getSlideshowRestore(), null);
    takeOver(a);
    T.eq(a._stateManager.getSlideshowRestore(), { kind: 'list', mode: 'mirror', monitors: ['DP-1', 'HDMI-1'] });
    a._backgroundList.destroy();
});

T.run('removal for good turns the slideshow back on as it was, and forgets the record (Q8)', () => {
    const a = applet();
    takeOver(a);
    const l = a.list;
    T.eq(shown(l), [['DP-1', false, 'file:///w/a.jpg'], ['HDMI-1', false, 'file:///w/b.jpg']], 'Wallshift took over');
    l.writes.length = 0;
    panels(OFF_PANEL);
    a.on_applet_removed_from_panel(false);
    T.eq(l.writes, ['save', 'mode ' + Mode.MIRROR], 'the slideshow is on again, and the mode is the user\'s once more');
    T.eq(l.saved[l.saved.length - 1], [['DP-1', true, 'file:///w/a.jpg'], ['HDMI-1', true, 'file:///w/b.jpg']], 'the pictures stay');
    T.eq(a._backgroundList, null, 'the list is let go as before');
    T.eq(l.handlers.size, 0);
    const after = new StateManager(a._stateDir);
    after.load();
    T.eq(after.getSlideshowRestore(), null, 'the record is gone from state.json: a Wallshift added later starts clean');
});

T.run('a reload or an update (Wallshift still on a panel) restores nothing and keeps the record (Q8)', () => {
    const a = applet();
    takeOver(a);
    a.list.writes.length = 0;
    panels(ON_PANEL);
    a.on_applet_removed_from_panel(false);
    T.eq(a.list.writes, [], 'nothing written');
    const after = new StateManager(a._stateDir);
    after.load();
    T.eq(after.getSlideshowRestore(), { kind: 'list', mode: 'mirror', monitors: ['DP-1', 'HDMI-1'] },
        'the new instance still knows what was switched off');
});

T.run('deleteConfig is not what tells a removal: the panels\' list is (Q8)', () => {
    for (const deleteConfig of [true, false]) {
        const a = applet();
        takeOver(a);
        a.list.writes.length = 0;
        panels(ON_PANEL);
        a.on_applet_removed_from_panel(deleteConfig);
        T.eq(a.list.writes, [], 'deleteConfig ' + deleteConfig + ', still on the panel: not a removal');
    }
    const b = applet();
    takeOver(b);
    b.list.writes.length = 0;
    panels(OFF_PANEL);
    b.on_applet_removed_from_panel(false);
    T.ok(b.list.writes.includes('save'), 'deleteConfig false, off the panel: a removal');
});

T.run('a panel list that cannot be read is not taken for a removal (Q8)', () => {
    const a = applet();
    takeOver(a);
    a.list.writes.length = 0;
    globalThis.global.settings = { get_strv: () => { throw new Error('no settings'); } };
    a.on_applet_removed_from_panel(false);
    T.eq(a.list.writes, []);
    const b = applet();
    takeOver(b);
    b.list.writes.length = 0;
    delete globalThis.global.settings;
    b.on_applet_removed_from_panel(false);
    T.eq(b.list.writes, [], 'no settings at all');
});

T.run('a slideshow the user turned back on is theirs: it is not in the record and not touched (Q8)', () => {
    const a = applet({ mode: Mode.INDEPENDENT, slideshow: false });
    takeOver(a);                                          // nothing to turn off: no record
    T.eq(a._stateManager.getSlideshowRestore(), null, 'a takeover that switched nothing off records nothing');
    const b = applet({ mode: Mode.INDEPENDENT, slideshow: true });
    takeOver(b);
    T.eq(b._stateManager.getSlideshowRestore().monitors, ['DP-1', 'HDMI-1']);
    b.list.userTurnsSlideshow('HDMI-1', true);            // the user, in System Settings: Wallshift pauses it
    T.ok(b._stateManager.isMonitorPaused('HDMI-1'));
    T.eq(b._stateManager.getSlideshowRestore().monitors, ['DP-1'], 'that monitor is no longer in the record');
    b.list.writes.length = 0;
    panels(OFF_PANEL);
    b.on_applet_removed_from_panel(false);
    T.eq(shown(b.list).map(s => s[1]), [true, true], 'DP-1 got its slideshow back; HDMI-1 was left as the user set it');
    T.eq(b.list.writes, ['save'], 'one save; the mode was independent all along');
});

T.run('a slideshow the user turned on and off again themselves is not turned on at removal (Q8)', () => {
    const a = applet({ mode: Mode.INDEPENDENT, slideshow: true });
    takeOver(a);
    a.list.userTurnsSlideshow('DP-1', true);
    a.list.userTurnsSlideshow('HDMI-1', true);            // both theirs now
    T.eq(a._stateManager.getSlideshowRestore(), null, 'nothing of Wallshift\'s left in the record');
    a.list.userTurnsSlideshow('DP-1', false);
    a.list.userTurnsSlideshow('HDMI-1', false);            // and off again, by the user
    a.list.writes.length = 0;
    panels(OFF_PANEL);
    a.on_applet_removed_from_panel(false);
    T.eq(a.list.writes, [], 'they chose that: nothing is put back');
});

T.run('after the user chose a slideshow of their own, Wallshift leaves the mode alone, and still restores the rest (Q8)', () => {
    for (const offAgain of [false, true]) {
        const a = applet();                                   // mirror mode, slideshow on
        takeOver(a);
        a.list.userTurnsSlideshow('HDMI-1', true);              // the user, in System Settings
        if (offAgain) a.list.userTurnsSlideshow('HDMI-1', false);
        T.eq(a._stateManager.getSlideshowRestore(), { kind: 'list', mode: null, monitors: ['DP-1'] },
            'turned on' + (offAgain ? ' and off again' : '') + ': the record has no mode any more');
        a.list.writes.length = 0;
        panels(OFF_PANEL);
        a.on_applet_removed_from_panel(false);
        T.eq(a.list.writes, ['save'], 'saved, and no mode written: it stays independent');
        T.eq(shown(a.list).map(s => s[1]), [true, !offAgain], 'DP-1 got its slideshow back; HDMI-1 is as the user left it');
    }
});

T.run('a monitor Wallshift takes again does not bring the mode back (Q8)', () => {
    const a = applet();
    takeOver(a);
    a.list.userTurnsSlideshow('HDMI-1', true);
    a._stateManager.setMonitorPaused('HDMI-1', false);          // resumed from the menu
    a._backgroundList.apply(AMONS, asgn('/w/a.jpg', '/w/c.jpg'), () => {}, ['DP-1', 'HDMI-1']);
    T.eq(a._stateManager.getSlideshowRestore(), { kind: 'list', mode: null, monitors: ['DP-1', 'HDMI-1'] });
    T.eq(Slideshow.addToRecord({ kind: 'list', mode: null, monitors: ['DP-1'] }, ['HDMI-1'], 'mirror').mode, null,
        'whatever mode a later takeover reports');
});

T.run('a monitor resumed in Wallshift after the user\'s slideshow is in the record again (Q8)', () => {
    const a = applet({ mode: Mode.INDEPENDENT, slideshow: true });
    takeOver(a);
    a.list.userTurnsSlideshow('HDMI-1', true);
    T.eq(a._stateManager.getSlideshowRestore().monitors, ['DP-1']);
    a._stateManager.setMonitorPaused('HDMI-1', false);    // resumed from the menu
    a._backgroundList.apply(AMONS, asgn('/w/a.jpg', '/w/c.jpg'), () => {}, ['DP-1', 'HDMI-1']);
    T.eq(a._stateManager.getSlideshowRestore().monitors, ['DP-1', 'HDMI-1'], 'Wallshift switched it off again, so it is in the record again');
});

T.run('a record from before a Cinnamon upgrade, or a broken one, restores nothing, and goes (Q8)', () => {
    for (const junk of [{ kind: 'switch' }, { kind: 'list', monitors: [] }, 'oops', 12, { kind: 'list', monitors: [3] }]) {
        const a = applet({ mode: Mode.INDEPENDENT, slideshow: false });
        a.list.load();
        a._stateManager.setSlideshowRestore(junk);
        a.list.writes.length = 0;
        panels(OFF_PANEL);
        a.on_applet_removed_from_panel(false);
        T.eq(a.list.writes, [], JSON.stringify(junk) + ': nothing written');
        const after = new StateManager(a._stateDir);
        after.load();
        T.eq(after.getSlideshowRestore(), null, 'and it is not kept for later');
    }
});

T.run('removing Wallshift with no record changes nothing (Q8)', () => {
    const a = applet({ mode: Mode.INDEPENDENT, slideshow: false });
    a.list.load();
    a.list.writes.length = 0;
    panels(OFF_PANEL);
    a.on_applet_removed_from_panel(false);
    T.eq(a.list.writes, []);
});

T.run('a Wallshift added again after a removal does not replay the old record (Q8)', () => {
    const a = applet();
    takeOver(a);
    panels(OFF_PANEL);
    a.on_applet_removed_from_panel(false);
    const b = applet({ dir: a._stateDir, mode: Mode.INDEPENDENT, slideshow: false });
    b.list.load();
    T.eq(b._stateManager.getSlideshowRestore(), null);
    b.list.writes.length = 0;
    b.on_applet_removed_from_panel(false);
    T.eq(b.list.writes, [], 'removed again with nothing switched off: nothing put back');
});

T.run('a failure while putting the slideshow back does not stop the applet being torn down (Q8)', () => {
    const a = applet();
    takeOver(a);
    a.list.failSave = true;
    panels(OFF_PANEL);
    a.on_applet_removed_from_panel(false);
    T.eq(a._backgroundList, null, 'still released');
    T.eq(a.list.handlers.size, 0);
});

T.run('after a reload, the new instance\'s removal puts back what the first one switched off (Q8)', () => {
    const a = applet();
    takeOver(a);
    panels(ON_PANEL);
    a.on_applet_removed_from_panel(false);               // a reload
    const b = applet({ dir: a._stateDir, mode: Mode.INDEPENDENT, slideshow: false });
    b.list.load();
    b.list.writes.length = 0;
    panels(OFF_PANEL);
    b.on_applet_removed_from_panel(false);               // a removal
    T.eq(b.list.writes, ['save', 'mode ' + Mode.MIRROR]);
    T.eq(b.list.saved[b.list.saved.length - 1].map(s => s[1]), [true, true], 'turned back on');
});

T.run('a {kind: switch} record left by an older Wallshift is replaced at the next takeover (Q8)', () => {
    const a = applet();
    a._stateManager.setSlideshowRestore({ kind: 'switch' });
    takeOver(a);
    T.eq(a._stateManager.getSlideshowRestore(), { kind: 'list', mode: 'mirror', monitors: ['DP-1', 'HDMI-1'] });
    a._backgroundList.destroy();
});

T.run('deleting the panel Wallshift is on is a removal: the panel is gone from panels-enabled, the entry stays (Q8)', () => {
    const a = applet();
    takeOver(a);
    a.list.writes.length = 0;
    panels(ON_PANEL, ['2:0:top']);                      // panel 1 was deleted; Cinnamon leaves Wallshift's entry
    a.on_applet_removed_from_panel(false);
    T.eq(a.list.writes, ['save', 'mode ' + Mode.MIRROR], 'the slideshow is put back, with the mode');
    const after = new StateManager(a._stateDir);
    after.load();
    T.eq(after.getSlideshowRestore(), null, 'and the record is forgotten');
});

T.run('a panel still in panels-enabled is not deleted: a moved panel or one whose monitor is unplugged restores nothing (Q8)', () => {
    for (const [what, list] of [['unplugged monitor', ['1:3:bottom']], ['moved', ['1:0:top']], ['other panels too', ['2:0:top', '1:1:left']]]) {
        const a = applet();
        takeOver(a);
        a.list.writes.length = 0;
        panels(ON_PANEL, list);
        a.on_applet_removed_from_panel(false);
        T.eq(a.list.writes, [], what + ': nothing written');
        const after = new StateManager(a._stateDir);
        after.load();
        T.ok(after.getSlideshowRestore() !== null, what + ': the record is kept');
    }
});

T.run('if panels-enabled or the entry cannot be read, it is not a removal (Q8)', () => {
    for (const [what, entries, mk] of [['panels-enabled unreadable', ON_PANEL, 'panels'], ['entry not understood', ['x:right:2:' + UUID + ':7'], 'ok']]) {
        const a = applet();
        takeOver(a);
        a.list.writes.length = 0;
        panels(entries, ['2:0:top']);
        if (mk === 'panels') globalThis.global.settings.get_strv = k => { if (k === 'panels-enabled') throw new Error('no'); return entries; };
        a.on_applet_removed_from_panel(false);
        T.eq(a.list.writes, [], what);
    }
});

T.run('a restore that fails was tried, and the applet is torn down all the same (Q8)', () => {
    const a = applet();
    takeOver(a);
    const l = a.list;
    let tried = 0;
    const save = l.save.bind(l);
    l.save = () => { tried++; return save(); };
    l.failSave = true;
    l.writes.length = 0;
    panels(OFF_PANEL);
    a.on_applet_removed_from_panel(false);
    T.eq(tried, 1, 'the restore went as far as saving, and the save threw');
    T.ok(!l.writes.some(w => w.startsWith('mode')), 'the mode was not written after it');
    T.eq([a._backgroundList, l.handlers.size, a._destroyed], [null, 0, true], 'the list is let go and the applet is torn down');
    const after = new StateManager(a._stateDir);
    after.load();
    T.eq(after.getSlideshowRestore(), null, 'the record is forgotten, not retried for ever');
});

T.run('the notices that Wallshift turned the slideshow off say that removing Wallshift turns it back on (Q8)', () => {
    const tail = ' Removing Wallshift turns it back on.';
    T.ok(Slideshow.turnedOffText(['A (DP-1)']).endsWith('on A (DP-1).' + tail), Slideshow.turnedOffText(['A (DP-1)']));
    T.ok(!Slideshow.pausedText(['A (DP-1)']).includes('Removing Wallshift'), 'the paused notice is as it was');
});

delete globalThis.global.settings;
T.exit();
