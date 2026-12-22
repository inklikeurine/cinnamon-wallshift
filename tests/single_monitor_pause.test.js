// One monitor connected: the menu has no Pause row for that monitor, so the top
// Pause Rotation switch stands for its pause too (0.4.0). It shows on for it, and
// turning it off (or middle-click, or the shortcut) resumes, which turns Cinnamon's
// slideshow off there again. The panel icon and tooltip agree with the switch.
// With two or more monitors the switch is the pause of everything, as before.
//
// Driven through the applet's own wallpaper pipeline: the real BackgroundList with a
// stand-in for CinnamonBg (6.8), the real 6.6 switch with GSettings in memory.
imports.gi.GLib.setenv('GSETTINGS_BACKEND', 'memory', true);   // before any Gio.Settings: never the real desktop
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
const Gio = imports.gi.Gio;
const appletDir = ARGV[0];
imports.searchPath.unshift(ARGV[2] + '/support');
const L = imports.appletLoader;
const { FakeItem, FakeSection } = L;
const { WallshiftApplet, require } = L.load(T, appletDir);
const BL = require('./modules/BackgroundList');
const Slideshow = require('./modules/Slideshow');
const Actions = require('./modules/Actions');
const StateManager = require('./modules/StateManager').StateManager;

const NORMAL = 'wallshift-symbolic', PAUSED = 'wallshift-paused-symbolic';
const ONE = { name: 'DP-1', displayName: 'ACME 27Q', primary: true };
const TWO = { name: 'HDMI-1', displayName: 'Contoso U32' };

// Cinnamon 6.8's wallpaper list, loaded, one entry per monitor (independent mode).
function fakeBg(connectors) {
    const Mode = { INDEPENDENT: 0, MIRROR: 1, SPANNED: 2 };
    let list = null;
    class List {
        static new() { list = new List(); return list; }
        constructor() {
            this.items = connectors.map(c => ({ connector: c, picture_uri: 'file:///old.jpg',
                                                picture_options: 'zoom', slideshow: false }));
            this.handlers = [];
        }
        connect(sig, cb) { this.handlers.push([sig, cb]); return this.handlers.length; }
        disconnect() {}
        get_monitor_infos() { return this.items.map(i => ({ connector: i.connector })); }
        get_n_items() { return this.items.length; }
        get_item(i) { return this.items[i] || null; }
        get_mode() { return Mode.INDEPENDENT; }
        save() {}
        save_pictures() {}
        // The user, in System Settings.
        userTurnsSlideshow(connector, on) {
            this.items.find(i => i.connector === connector).slideshow = on;
            for (const [sig, cb] of this.handlers) if (sig === 'config-changed') cb(this);
        }
    }
    return { Mode, List, get list() { return list; } };
}

// opts: monitors, sync, legacy (Cinnamon 6.6). a.plug(monitors) changes what is connected.
function fakeApplet(opts) {
    const a = Object.create(WallshiftApplet.prototype);
    let monitors = opts.monitors || [ONE];
    a.plug = m => { monitors = m; };
    a._destroyed = false;
    a._monitorsReady = true;
    a._compositeInProgress = false;
    a._historyPosition = 0;
    a._syncMode = !!opts.sync;
    a._monitorConfig = { monitors: {} };
    a._globalFolder = '/w';
    a._favoritesFolder = '/nonexistent-favs';
    a._showNotifications = false;
    a._monitorManager = { getMonitors: () => monitors };
    a._stateManager = new StateManager(T.tmpDir('state'));
    a._stateManager.load();
    a._carouselManager = { isOpen: () => false, onWallpaperChanged() {} };
    let n = 0;
    const pool = () => ({ next: () => '/w/' + (++n) + '.jpg', getCount: () => 5 });
    a._syncPool = opts.sync ? pool() : null;
    a._imagePools = new Map(opts.sync ? [] : [['DP-1', pool()], ['HDMI-1', pool()]]);
    a._timerId = 1;
    a._timerInterval = 300;
    a._timerStartedAt = imports.gi.GLib.get_monotonic_time();
    a._startTimer = () => { a._timerId = 1; };
    a._stopTimer = () => { a._timerId = null; };
    if (opts.legacy) {
        a._backgroundList = null;
        a.written = [];
        a._compositor = { compose: (m, as, cb) => { a.composedFor = as; cb(null, '/c/x.jpg', 'zoom'); } };
        a._applyWallpaper = () => { a.written.push(a.composedFor['DP-1'].path); };
        a._slideshow = new Slideshow.LegacySlideshow(() => a._onLegacySlideshowOn());
    } else {
        const Bg = fakeBg(monitors.map(m => m.name));
        a._backgroundList = new BL.BackgroundList(Bg);
        a._backgroundList.managedNow = () => a._managedNames(monitors);
        a._backgroundList.onSlideshowOn = names => a._onSlideshowOn(names);
        a.bg = Bg.list;
        a._slideshow = null;
    }
    a.menu = new FakeSection();
    a.menu.connect = () => {};
    a.menu.close = () => {};
    a._buildMenu();
    a._changeWallpaper();       // Wallshift is rotating
    return a;
}

// The top switch as the menu shows it when opened, and a click on it.
const switchShows = a => { a._updateMenuState(); return a._pauseItem.state; };
const clickSwitch = a => { a._pauseItem.state = !switchShows(a); a._pauseItem.handlers.toggled(); };
const shortcut = a => a._onShortcut(Actions.SHORTCUTS.find(s => s.key === 'shortcut-pause'));
// Switch, icon and first tooltip line.
const shown = a => [switchShows(a), a.iconName, a.tooltip.split('\n')[0].includes('paused')];
const PAUSED_SHOWN = [true, PAUSED, true], RUNNING_SHOWN = [false, NORMAL, false];
const pauses = a => [a._stateManager.isPaused(), a._stateManager.isMonitorPaused('DP-1')];

T.run('6.8, one monitor: a slideshow turned on shows on the switch, icon and tooltip; switch off resumes and turns it off', () => {
    const a = fakeApplet({});
    a._stateManager.setMonitorPaused('HDMI-3', true);          // left from a monitor that is not connected
    T.eq(shown(a), RUNNING_SHOWN, 'rotating');
    a.bg.userTurnsSlideshow('DP-1', true);
    T.eq(pauses(a), [false, true], 'the monitor is paused, not everything');
    T.eq(shown(a), PAUSED_SHOWN, 'and it shows');
    const before = a.bg.items[0].picture_uri;
    clickSwitch(a);
    T.eq(pauses(a), [false, false], 'resumed');
    T.eq(a.bg.items[0].slideshow, false, 'Cinnamon\u2019s slideshow is off there again');
    T.ok(a.bg.items[0].picture_uri !== before, 'with a new picture');
    T.eq(shown(a), RUNNING_SHOWN);
    T.ok(a._stateManager.isMonitorPaused('HDMI-3'), 'the pause of the unconnected monitor is kept');
    const next = a.bg.items[0].picture_uri;
    Actions.run(a, 'next');
    T.ok(a.bg.items[0].picture_uri !== next, 'Next changes the picture');
});

T.run('6.6, one monitor: the same with Cinnamon\u2019s one slideshow switch; other monitors\u2019 stored pauses stay', () => {
    const settings = new Gio.Settings({ schema_id: 'org.cinnamon.desktop.background.slideshow' });
    settings.set_boolean('slideshow-enabled', false);
    const a = fakeApplet({ legacy: true });
    for (const c of ['HDMI-1', 'HDMI-3']) a._stateManager.setMonitorPaused(c, true);   // not connected now
    settings.set_boolean('slideshow-enabled', true);
    T.eq(pauses(a), [false, true]);
    T.eq(shown(a), PAUSED_SHOWN);
    a.written = [];
    clickSwitch(a);
    T.eq(settings.get_boolean('slideshow-enabled'), false, 'the slideshow is off again');
    T.eq(a.written.length, 1, 'and a new picture is written');
    T.eq(pauses(a), [false, false]);
    T.eq(shown(a), RUNNING_SHOWN);
    T.ok(a._stateManager.isMonitorPaused('HDMI-1') && a._stateManager.isMonitorPaused('HDMI-3'),
        'the pauses of unconnected monitors are kept');
    a._slideshow.destroy();
});

T.run('one monitor: middle-click and the keyboard shortcut go by what the switch shows', () => {
    for (const [what, press] of [['middle-click', a => a.on_applet_middle_clicked()], ['shortcut', shortcut]]) {
        const a = fakeApplet({});
        a.bg.userTurnsSlideshow('DP-1', true);
        press(a);
        T.eq(pauses(a), [false, false], what + ': the switch showed on, so it resumes');
        T.eq(a.bg.items[0].slideshow, false, what + ': slideshow off again');
        press(a);
        T.eq(pauses(a), [true, false], what + ': pressed again, it pauses everything as before');
        T.eq(shown(a), PAUSED_SHOWN);
        press(a);
        T.eq(shown(a), RUNNING_SHOWN);
    }
});

T.run('one monitor: with both pauses, turning the switch off clears both', () => {
    const a = fakeApplet({});
    clickSwitch(a);                                            // pause everything
    a.bg.userTurnsSlideshow('DP-1', true);                     // then the slideshow
    T.eq(pauses(a), [true, true]);
    clickSwitch(a);
    T.eq(pauses(a), [false, false]);
    T.eq(a.bg.items[0].slideshow, false);
    T.eq(a._timerId, 1, 'rotation carries on');
});

T.run('a monitor paused by hand with two connected: the switch leaves it alone until it is the only one', () => {
    const a = fakeApplet({ monitors: [ONE, TWO] });
    Actions.run(a, 'monitor-pause', 'DP-1', true);
    T.eq(shown(a), RUNNING_SHOWN, 'two monitors: the switch is the pause of everything');
    shortcut(a);
    T.eq(pauses(a), [true, true]);
    clickSwitch(a);
    T.eq(pauses(a), [false, true], 'two monitors: turning it off keeps the monitor\u2019s own pause');
    a.plug([ONE]);                                             // HDMI-1 unplugged
    a._updateTooltip();                                        // as after the pools are rebuilt
    T.eq(a.iconName, PAUSED);
    T.eq(shown(a), PAUSED_SHOWN, 'now it is the only one, and the switch says it is paused');
    clickSwitch(a);
    T.eq(pauses(a), [false, false]);
    T.eq(shown(a), RUNNING_SHOWN);
});

T.run('Sync mode, one monitor: a pause the slideshow caused shows and can be resumed; one that stops nothing does not show', () => {
    const a = fakeApplet({ sync: true });
    a.bg.userTurnsSlideshow('DP-1', true);
    T.eq(shown(a), PAUSED_SHOWN);
    clickSwitch(a);
    T.eq(pauses(a), [false, false]);
    T.eq(a.bg.items[0].slideshow, false);
    T.eq(shown(a), RUNNING_SHOWN);
    a.bg.userTurnsSlideshow('DP-1', true);
    a.bg.userTurnsSlideshow('DP-1', false);                    // the user turns it off again in Cinnamon
    a._updateTooltip();                                        // as when the pointer goes over the icon
    T.eq(shown(a), RUNNING_SHOWN, 'Sync mode rotates it again, so nothing says paused');
    shortcut(a);
    T.eq(shown(a), PAUSED_SHOWN, 'the shortcut pauses, not "resumes" a monitor that was rotating');
});

T.exit();
