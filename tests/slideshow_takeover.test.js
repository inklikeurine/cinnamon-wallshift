// Cinnamon 6.8's own slideshow (0.4.0, Q7): on the monitors Wallshift rotates it is
// turned off, in the same save() as Wallshift's first pictures, and the user is
// told once. If the user turns it back on, Wallshift does not fight: it pauses those
// monitors (read from the monitors' slideshow switch, since Wallshift's own saves
// send config-changed as well), and resuming a monitor turns the slideshow off again.
//
// CinnamonBg is replaced by a stand-in that behaves as the real one did in the
// Mint 27 VM: empty until Cinnamon reports the monitors, a mode switch that rebuilds
// the list later and copies the slideshow switch to every entry, one save() that
// writes everything.
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
const appletDir = ARGV[0];
imports.searchPath.unshift(ARGV[2] + '/support');
const L = imports.appletLoader;
const { notified } = L;
const { WallshiftApplet, require } = L.load(T, appletDir);
const BL = require('./modules/BackgroundList');
const Actions = require('./modules/Actions');

const Mode = { INDEPENDENT: 0, MIRROR: 1, SPANNED: 2 };

class FakeItem {
    constructor(connector, uri, options, slideshow) {
        this.connector = connector;
        this.picture_uri = uri;
        this.picture_options = options;
        this.slideshow = slideshow;
    }
}

// connectors: the monitors Cinnamon reports. mode: the mode the user had.
// slideshow: whether Cinnamon's slideshow was on (every entry, as in mirror mode).
function fakeBg(connectors, mode, slideshow) {
    const lists = [];
    class List {
        static new() { const l = new List(); lists.push(l); return l; }
        constructor() {
            this.connectors = connectors.slice();
            this.mode = mode;
            this.items = [];
            this.loaded = false;
            this.saves = [];           // [connector, slideshow, picture] of every entry, at each save()
            this.writes = [];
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
        set_mode(m) { this.writes.push('mode ' + m); this.mode = m; this.items = []; }
        save() {
            this.writes.push('save');
            this.saves.push(this.items.map(i => [i.connector, i.slideshow, i.picture_uri]));
        }
        save_pictures() { this.writes.push('save_pictures'); }
        load() { this.loaded = true; this.rebuild(); this.emit('monitors-changed'); }
        rebuild() {
            const first = this.items[0] || new FakeItem(null, 'file:///old/user.jpg', 'zoom', slideshow);
            this.items = this.mode === Mode.INDEPENDENT
                ? this.connectors.map(c => new FakeItem(c, first.picture_uri, first.picture_options, first.slideshow))
                : [new FakeItem(null, first.picture_uri, first.picture_options, first.slideshow)];
            this.emit('config-changed');
        }
        // The user, in System Settings.
        userTurnsSlideshow(connector, on) {
            this.items.find(i => i.connector === connector).slideshow = on;
            this.emit('config-changed');
        }
    }
    return { Mode, List, lists };
}

const MONS = [{ name: 'DP-1' }, { name: 'HDMI-1' }];
const asgn = (one, two) => {
    const a = {};
    if (one) a['DP-1'] = { path: one, scaling: 'zoom' };
    if (two) a['HDMI-1'] = { path: two, scaling: 'zoom' };
    return a;
};

// ── The wallpaper list ─────────────────────────────────────────────────────────

T.run('a slideshow Cinnamon had on is turned off in the same save() as the first pictures, and said once (Q7)', () => {
    const Bg = fakeBg(['DP-1', 'HDMI-1'], Mode.MIRROR, true);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    const off = [], on = [], results = [];
    bl.onSlideshowOff = c => off.push(c);
    bl.onSlideshowOn = c => on.push(c);
    l.load();
    bl.apply(MONS, asgn('/w/a.jpg', '/w/b.jpg'), err => results.push(err), ['DP-1', 'HDMI-1']);
    l.rebuild();    // the mode switch rebuilds the list, and copies the slideshow to every entry
    T.eq(l.writes, ['mode ' + Mode.INDEPENDENT, 'save'], 'one save after the mode switch');
    T.eq(l.saves[0], [['DP-1', false, 'file:///w/a.jpg'], ['HDMI-1', false, 'file:///w/b.jpg']],
        'the pictures and the slideshow switches off are in that one save');
    T.eq(off, [['DP-1', 'HDMI-1']], 'the notice is asked for once, for both monitors');
    T.eq(on, [], 'the copy the mode switch made is not taken for the user turning the slideshow on');
    T.eq(results, [null]);
    bl.apply(MONS, asgn('/w/c.jpg', '/w/d.jpg'), () => {}, ['DP-1', 'HDMI-1']);
    T.eq(off, [['DP-1', 'HDMI-1']], 'a later rotation says nothing more');
    bl.destroy();
});

T.run('a monitor Wallshift does not rotate keeps its slideshow, and is not written to (Q7)', () => {
    const Bg = fakeBg(['DP-1', 'HDMI-1'], Mode.INDEPENDENT, true);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    const off = [];
    bl.onSlideshowOff = c => off.push(c);
    l.load();
    bl.apply(MONS, asgn('/w/a.jpg', '/w/b.jpg'), () => {}, ['DP-1']);
    T.eq(l.items.map(i => [i.connector, i.slideshow, i.picture_uri]),
        [['DP-1', false, 'file:///w/a.jpg'], ['HDMI-1', true, 'file:///old/user.jpg']],
        'DP-1 is Wallshift\'s; HDMI-1 keeps its slideshow and the picture it shows');
    T.eq(off, [['DP-1']]);
    bl.destroy();
});

T.run('a slideshow the user turns back on is reported once, read from the switch (Q7)', () => {
    const Bg = fakeBg(['DP-1', 'HDMI-1'], Mode.INDEPENDENT, true);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    const on = [];
    bl.onSlideshowOn = c => on.push(c);
    l.load();
    bl.apply(MONS, asgn('/w/a.jpg', '/w/b.jpg'), () => {}, ['DP-1', 'HDMI-1']);
    l.emit('config-changed');
    T.eq(on, [], 'config-changed alone (Wallshift\'s own saves send it) is not enough');
    l.userTurnsSlideshow('HDMI-1', true);
    T.eq(on, [['HDMI-1']], 'the switch on one monitor is');
    l.emit('config-changed');
    T.eq(on, [['HDMI-1']], 'and it is said only once');
    T.eq(l.items.find(i => i.connector === 'DP-1').slideshow, false, 'the other monitor is untouched');
    bl.destroy();
});

T.run('after the user turned a slideshow on, Wallshift leaves that monitor alone until it is resumed (Q7)', () => {
    const Bg = fakeBg(['DP-1', 'HDMI-1'], Mode.INDEPENDENT, false);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    l.load();
    bl.apply(MONS, asgn('/w/a.jpg', '/w/b.jpg'), () => {}, ['DP-1', 'HDMI-1']);
    l.userTurnsSlideshow('HDMI-1', true);
    l.items[1].picture_uri = 'file:///slides/s1.jpg';          // what the slideshow shows now
    bl.apply(MONS, asgn('/w/c.jpg', '/w/b.jpg'), () => {}, ['DP-1']);   // HDMI-1 is paused: not managed
    T.eq(l.items.map(i => i.picture_uri), ['file:///w/c.jpg', 'file:///slides/s1.jpg'],
        'the saved picture of the paused monitor is not put back over the slideshow');
    T.eq(bl.hasSlideshow('HDMI-1'), true);
    T.eq(bl.hasSlideshow('DP-1'), false);
    bl.apply(MONS, asgn('/w/c.jpg', '/w/e.jpg'), () => {}, ['DP-1', 'HDMI-1']);   // resumed
    T.eq(l.items.map(i => [i.slideshow, i.picture_uri]), [[false, 'file:///w/c.jpg'], [false, 'file:///w/e.jpg']],
        'resumed: the slideshow goes off and Wallshift\'s picture shows');
    bl.destroy();
});

T.run('who is rotated is asked each time: a monitor resumed, or paused by hand, since the last change (Q7)', () => {
    const Bg = fakeBg(['DP-1', 'HDMI-1'], Mode.INDEPENDENT, false);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    const paused = new Set(['HDMI-1']);
    bl.managedNow = () => ['DP-1', 'HDMI-1'].filter(c => !paused.has(c));
    const on = [];
    bl.onSlideshowOn = c => on.push(c);
    l.load();
    bl.apply(MONS, asgn('/w/a.jpg', '/w/b.jpg'), () => {}, bl.managedNow());   // HDMI-1 paused
    paused.delete('HDMI-1');                                // resumed from the menu; no change of ours follows
    l.userTurnsSlideshow('HDMI-1', true);
    T.eq(on, [['HDMI-1']], 'a slideshow turned on after a resume is noticed, not fought');
    paused.add('HDMI-1');                                   // what the applet does about it
    paused.add('DP-1');                                     // paused by hand
    l.userTurnsSlideshow('DP-1', true);
    T.eq(on, [['HDMI-1']], 'a monitor paused by hand is not reported (it is already paused)');
    bl.destroy();
});

T.run('each slideshow the user turns on is reported once, however often the list changes after (Q7)', () => {
    const Bg = fakeBg(['DP-1', 'HDMI-1'], Mode.INDEPENDENT, false);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    bl.managedNow = () => ['DP-1', 'HDMI-1'];     // as if the pause did not take them out
    const on = [];
    bl.onSlideshowOn = c => on.push(c);
    l.load();
    bl.apply(MONS, asgn('/w/a.jpg', '/w/b.jpg'), () => {}, ['DP-1', 'HDMI-1']);
    l.userTurnsSlideshow('DP-1', true);
    l.userTurnsSlideshow('HDMI-1', true);
    l.emit('config-changed');
    T.eq(on, [['DP-1'], ['HDMI-1']], 'the second monitor is reported alone, and nothing is repeated');
    l.userTurnsSlideshow('DP-1', false);
    l.userTurnsSlideshow('DP-1', true);
    T.eq(on, [['DP-1'], ['HDMI-1'], ['DP-1']], 'turned off and on again: reported again');
    bl.destroy();
});

T.run('a slideshow Wallshift turned off and the user turns on again is reported again (Q7)', () => {
    const Bg = fakeBg(['DP-1', 'HDMI-1'], Mode.INDEPENDENT, false);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    const paused = new Set();
    bl.managedNow = () => ['DP-1', 'HDMI-1'].filter(c => !paused.has(c));
    const on = [];
    bl.onSlideshowOn = c => { on.push(c); c.forEach(x => paused.add(x)); };   // the applet pauses them
    l.load();
    bl.apply(MONS, asgn('/w/a.jpg', '/w/b.jpg'), () => {}, bl.managedNow());
    l.userTurnsSlideshow('HDMI-1', true);
    T.eq(on, [['HDMI-1']]);
    paused.delete('HDMI-1');                                  // resumed from the menu...
    bl.apply(MONS, asgn('/w/a.jpg', '/w/c.jpg'), () => {}, bl.managedNow());    // ...which sets a picture
    T.eq(l.items[1].slideshow, false, 'Wallshift turned the slideshow off again');
    l.userTurnsSlideshow('HDMI-1', true);
    T.eq(on, [['HDMI-1'], ['HDMI-1']], 'the user turning it on once more is reported again, not ignored');
    bl.destroy();
});

T.run('at start-up, entries that Cinnamon has not announced yet are not taken for a slideshow turned on (Q7)', () => {
    const Bg = fakeBg(['DP-1', 'HDMI-1'], Mode.INDEPENDENT, true);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    const on = [], off = [];
    bl.onSlideshowOn = c => on.push(c);
    bl.onSlideshowOff = c => off.push(c);
    bl.apply(MONS, asgn('/w/a.jpg', '/w/b.jpg'), () => {}, ['DP-1', 'HDMI-1']);
    l.rebuild();                    // entries exist, the monitor list is still empty: config-changed arrives first
    T.eq(on, [], 'nothing is reported while the change waits');
    l.loaded = true;
    l.emit('monitors-changed');
    T.eq([on, off], [[], [['DP-1', 'HDMI-1']]], 'it is a takeover: the slideshow is turned off');
    bl.destroy();
});

T.run('destroy() stops the slideshow reports (Q7)', () => {
    const Bg = fakeBg(['DP-1'], Mode.INDEPENDENT, false);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    const on = [];
    bl.onSlideshowOn = c => on.push(c);
    l.load();
    bl.apply([{ name: 'DP-1' }], { 'DP-1': { path: '/w/a.jpg', scaling: 'zoom' } }, () => {}, ['DP-1']);
    bl.destroy();
    T.eq(bl.onSlideshowOn, null, 'the handler is let go');
    T.eq(l.handlers.size, 0);
});

// ── The applet ─────────────────────────────────────────────────────────────────

const AMONS = [
    { name: 'DP-1',   displayName: 'ACME 27Q', primary: true },
    { name: 'HDMI-1', displayName: 'Contoso U32' },
    { name: 'DP-2',   displayName: 'DP-2' },
];
function fakeApplet(opts) {
    const a = Object.create(WallshiftApplet.prototype);
    const paused = new Set(opts.paused || []);
    if (opts.slideshowOn) a._backgroundList = { hasSlideshow: n => opts.slideshowOn.includes(n) };
    a._destroyed = false;
    a._syncMode = !!opts.sync;
    a._monitorConfig = { monitors: { 'DP-2': { enabled: false } } };
    a._globalFolder = '/w';
    a._monitorManager = { getMonitors: () => AMONS };
    a._stateManager = {
        isMonitorPaused: n => paused.has(n),
        setMonitorPaused: (n, v) => { v ? paused.add(n) : paused.delete(n); },
        getMonitorRecord: () => null,
    };
    a.paused = paused;
    a._updateTooltip = () => { a.tooltips = (a.tooltips || 0) + 1; };
    a._changeMonitorWallpaper = n => { (a.changed = a.changed || []).push(n); };
    return a;
}

T.run('the monitors Wallshift rotates are the enabled ones that are not paused (Q7)', () => {
    const a = fakeApplet({ paused: ['HDMI-1'] });
    T.eq(a._managedNames(AMONS), ['DP-1'], 'DP-2 is disabled in Wallshift, HDMI-1 is paused');
    const s = fakeApplet({ paused: ['HDMI-1'], sync: true, slideshowOn: [] });
    T.eq(s._managedNames(AMONS), ['DP-1', 'HDMI-1'], 'in Sync mode a monitor paused by hand still rotates, as before');
    const w = fakeApplet({ paused: ['HDMI-1'], sync: true, slideshowOn: ['HDMI-1'] });
    T.eq(w._managedNames(AMONS), ['DP-1'], 'in Sync mode, a paused monitor with a slideshow on is left alone');
});

T.run('a change on Cinnamon 6.8 names the monitors Wallshift rotates to the wallpaper list (Q7)', () => {
    const a = fakeApplet({ paused: ['HDMI-1'] });
    let managed = null;
    a._backgroundList = { apply: (m, as, cb, mg) => { managed = mg; } };
    a._compose(AMONS, {}, false, null);
    T.eq(managed, ['DP-1']);
});

T.run('a slideshow turned back on pauses those monitors and says why (Q7)', () => {
    const a = fakeApplet({});
    notified.length = 0;
    a._onSlideshowOn(['HDMI-1']);
    T.ok(a._stateManager.isMonitorPaused('HDMI-1'), 'paused');
    T.ok(!a._stateManager.isMonitorPaused('DP-1'), 'the other monitor keeps rotating');
    T.eq(a.tooltips, 1, 'the tooltip is refreshed');
    T.eq(notified.length, 1);
    T.ok(notified[0][1].includes('Contoso U32 (HDMI-1)') && /slideshow is on/.test(notified[0][1]) && /paused/.test(notified[0][1]),
        'the notice names the monitor and the slideshow: ' + notified[0][1]);
});

T.run('the notice that Wallshift turned the slideshow off names the monitors (Q7)', () => {
    const a = fakeApplet({});
    notified.length = 0;
    a._onSlideshowOff(['DP-1', 'HDMI-1']);
    T.eq(notified.length, 1);
    T.ok(notified[0][1].includes('ACME 27Q (DP-1), Contoso U32 (HDMI-1)') && /turned off Cinnamon/.test(notified[0][1]),
        'names both monitors: ' + notified[0][1]);
    a._destroyed = true;
    a._onSlideshowOff(['DP-1']);
    T.eq(notified.length, 1, 'nothing after the applet is removed');
});

T.run('the notices read right for one monitor and for several (Q7)', () => {
    const Slideshow = require('./modules/Slideshow');
    const one = Slideshow.pausedText(['A (DP-1)'], false), two = Slideshow.pausedText(['A (DP-1)', 'B (DP-2)'], false);
    T.eq(one, 'Cinnamon\u2019s slideshow is on for A (DP-1), so Wallshift paused that monitor. Resume it in the Wallshift menu.');
    T.eq(two, 'Cinnamon\u2019s slideshow is on for A (DP-1), B (DP-2), so Wallshift paused those monitors. Resume them in the Wallshift menu.');
    T.eq(Slideshow.turnedOffText(['A (DP-1)', 'B (DP-2)'], false), 'Wallshift turned off Cinnamon\u2019s slideshow on A (DP-1), B (DP-2). Removing Wallshift turns it back on.');
    T.eq(Slideshow.turnedOffText([], true), 'Wallshift turned off Cinnamon\u2019s slideshow. Removing Wallshift turns it back on.');
    T.eq(Slideshow.pausedText([], true), 'Cinnamon\u2019s slideshow is on, so Wallshift paused rotation. Resume a monitor in the Wallshift menu.');
});

T.run('resuming a monitor whose slideshow is on changes its picture, which turns the slideshow off (Q7)', () => {
    const a = fakeApplet({});
    a._backgroundList = { hasSlideshow: n => n === 'HDMI-1' };
    Actions.run(a, 'monitor-pause', 'HDMI-1', false);
    T.eq(a.changed, ['HDMI-1'], 'resumed with a slideshow on: its next picture is set now');
    a.changed = [];
    Actions.run(a, 'monitor-pause', 'DP-1', false);
    T.eq(a.changed, [], 'no slideshow there: resuming only resumes');
    Actions.run(a, 'monitor-pause', 'HDMI-1', true);
    T.eq(a.changed, [], 'pausing does nothing more');
    T.ok(a._stateManager.isMonitorPaused('HDMI-1'));
});

T.run('a monitor resumed while a change is being made is handled when that change is done (Q7)', () => {
    const a = fakeApplet({});
    a._backgroundList = { hasSlideshow: () => true };
    a._compositeInProgress = true;
    a._onMonitorResumed('HDMI-1');
    T.eq(a.changed, undefined, 'not dropped, not started in the middle of the other');
    a._compositeInProgress = false;
    a._checkPending();
    T.eq(a.changed, ['HDMI-1'], 'done afterwards');
    a._checkPending();
    T.eq(a.changed, ['HDMI-1'], 'once');
});

T.run('a monitor paused again before the change it waited for is done is left alone (Q7)', () => {
    const a = fakeApplet({});
    a._backgroundList = { hasSlideshow: () => true };
    a._compositeInProgress = true;
    a._onMonitorResumed('HDMI-1');
    a._stateManager.setMonitorPaused('HDMI-1', true);       // paused again meanwhile
    a._compositeInProgress = false;
    a._checkPending();
    T.eq(a.changed, undefined, 'no picture chosen for it');
});

T.run('in Sync mode a monitor paused by hand keeps rotating, and one whose slideshow is on is left alone (Q7)', () => {
    const Bg = fakeBg(['DP-1', 'HDMI-1'], Mode.INDEPENDENT, false);
    const bl = new BL.BackgroundList(Bg);
    const l = Bg.lists[0];
    const a = fakeApplet({ sync: true, paused: ['DP-1'] });      // DP-1 paused by hand earlier
    a._backgroundList = bl;
    bl.managedNow = () => a._managedNames(AMONS);
    bl.onSlideshowOn = names => a._onSlideshowOn(names);
    l.load();
    bl.apply(MONS, asgn('/w/a.jpg', '/w/a.jpg'), () => {}, bl.managedNow());
    l.userTurnsSlideshow('HDMI-1', true);                        // the user, in System Settings
    T.ok(a._stateManager.isMonitorPaused('HDMI-1'), 'paused because of its slideshow');
    notified.length = 0;
    bl.apply(MONS, asgn('/w/b.jpg', '/w/b.jpg'), () => {}, bl.managedNow());
    T.eq(l.items.map(i => [i.slideshow, i.picture_uri]),
        [[false, 'file:///w/b.jpg'], [true, 'file:///w/a.jpg']],
        'the hand-paused DP-1 took the new picture; HDMI-1 keeps its slideshow and its picture');
    T.eq(notified.length, 0, 'nothing said again');
    bl.destroy();
});

T.run('the 6.8 wallpaper list is wired to the applet\'s slideshow handling (Q7)', () => {
    const { src } = L.load(T, appletDir);
    const ctor = src.slice(src.indexOf('constructor('), src.indexOf('_bindSettings() {'));
    T.ok(/_backgroundList\.onSlideshowOff\s*=/.test(ctor) && /_backgroundList\.onSlideshowOn\s*=/.test(ctor),
        'the constructor sets both handlers');
    T.ok(/_backgroundList\.managedNow\s*=/.test(ctor), 'and tells the list who is rotated, whenever it asks');
});

T.exit();
