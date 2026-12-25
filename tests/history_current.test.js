// What a monitor shows is what Wallshift takes as its current picture (#46), after
// Previous, after Next through history and after Next back to the newest pictures.
// Trash, Favorite, Swap and the carousel act on that record, so Trash must never
// take a file that is not on screen.
//
// Driven through the applet's own pipeline with real files and the real
// StateManager: the real BackgroundList with a stand-in for CinnamonBg (6.8), and
// stand-ins for the compositor and the wallpaper key (6.6). `gio trash` is not run:
// the file it would be given is noted.
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
imports.searchPath.unshift(ARGV[2] + '/support');
const L = imports.appletLoader;
const { notified } = L;
const { WallshiftApplet, require } = L.load(T, ARGV[0]);
const BL = require('./modules/BackgroundList');
const Utils = require('./modules/Utils');
const StateManager = require('./modules/StateManager').StateManager;

const trashed = [];
Utils.spawnAsync = argv => { if (argv[0] === 'gio') trashed.push(argv[2].split('/').pop()); };

const MONS = [
    { name: 'DP-1',   displayName: 'ACME 27Q', primary: true },
    { name: 'HDMI-1', displayName: 'Contoso U32' },
];
const BLACK = 'black';
const base = path => path.split('/').pop();

// Cinnamon 6.8's wallpaper list, loaded, independent mode.
function fakeBg() {
    const items = MONS.map(m => ({ connector: m.name, picture_uri: '', picture_options: 'zoom', slideshow: false }));
    const list = {
        items, fail: false,
        connect: () => 1, disconnect() {},
        get_monitor_infos: () => items.map(i => ({ connector: i.connector })),
        get_n_items: () => items.length,
        get_item: i => items[i] || null,
        get_mode: () => 0,
        save() { if (this.fail) throw new Error('not saved'); },
        save_pictures() { this.save(); },
    };
    return { Mode: { INDEPENDENT: 0, MIRROR: 1, SPANNED: 2 }, List: { new: () => list }, list };
}

// opts: legacy (6.6), dir (pictures and state of an earlier applet: a reload).
function applet(opts = {}) {
    const a = Object.create(WallshiftApplet.prototype);
    a.dir = opts.dir || T.tmpDir('hist');
    a._destroyed = false;
    a._historyPosition = 0;
    a._compositeInProgress = false;
    a._showNotifications = true;
    a._monitorConfig = { monitors: {} };
    a._monitorManager = { getMonitors: () => MONS };
    a._stateManager = new StateManager(a.dir);
    a._stateManager.load();
    a.carousel = {};                                    // what the carousel marks and acts on
    a._carouselManager = { onWallpaperChanged: (n, p) => { a.carousel[n] = base(p); } };
    a._resetTimer = () => {};
    a._startTimer = () => {};
    a._updateTooltip = () => {};
    a._syncPool = null;
    a._imagePools = new Map(MONS.map((m, i) => {
        let n = 0;
        return [m.name, {
            next: () => {
                let path = a.dir + '/' + 'ab'[i] + (++n) + '.png';
                T.writeFile(path, 'picture');
                return path;
            },
            removePath() {},
        }];
    }));
    const screen = {};
    if (opts.legacy) {
        a._backgroundList = null;
        a._slideshow = null;
        let composed = null;
        a._compositor = { compose: (m, as, cb) => { composed = as; cb(null, '/composite.jpg', 'spanned'); } };
        // The composite: a monitor nothing was given to is black.
        a._applyWallpaper = () => {
            for (let m of MONS) screen[m.name] = composed[m.name] ? base(composed[m.name].path) : BLACK;
        };
        a.screen = () => Object.assign({}, screen);
    } else {
        const Bg = fakeBg();
        a._backgroundList = new BL.BackgroundList(Bg);
        a.list = Bg.list;
        a.screen = () => Object.fromEntries(Bg.list.items.map(i => [i.connector, base(i.picture_uri)]));
    }
    return a;
}

const recorded = a => Object.fromEntries(MONS.map(m => {
    let rec = a._stateManager.getMonitorRecord(m.name);
    return [m.name, rec ? base(rec.currentImage) : null];
}));
const both = (a, b) => ({ 'DP-1': a, 'HDMI-1': b });
// The screen, the record and the carousel all say the same.
function showing(a, want, what) {
    T.eq(a.screen(), want, what + ': on screen');
    T.eq(recorded(a), want, what + ': recorded as current');
    T.eq(a.carousel, want, what + ': the carousel');
}
// Wallshift starts, then Next twice: a1 b1, a2 b2, a3 b3.
function rotated(opts) {
    const a = applet(opts);
    a._changeWallpaper();
    a._navigateNext();
    a._navigateNext();
    T.eq(a.screen(), both('a3.png', 'b3.png'), 'set up');
    return a;
}
function trash(a, monitor) {
    trashed.length = 0;
    a._runAction('trash', monitor);
    return trashed.slice();
}

for (const [cinnamon, opts] of [['6.8', {}], ['6.6', { legacy: true }]]) {
    T.run(cinnamon + ': after Previous, Trash takes the picture on screen', () => {
        const a = rotated(opts);
        a._navigatePrevious();
        showing(a, both('a2.png', 'b2.png'), 'Previous');
        T.eq(trash(a, 'DP-1'), ['a2.png'], 'the file Trash takes');
        showing(a, both('a4.png', 'b2.png'), 'after Trash: only that monitor moved on');
    });

    T.run(cinnamon + ': the record follows Previous and Next through history, adding nothing to it', () => {
        const a = rotated(opts);
        notified.length = 0;
        a._navigatePrevious();
        a._navigatePrevious();
        showing(a, both('a1.png', 'b1.png'), 'Previous twice');
        a._navigateNext();
        showing(a, both('a2.png', 'b2.png'), 'Next, still in the past');
        T.eq([a._historyPosition, a._stateManager.getHistoryLength()], [1, 3], 'position and history');
        a._navigateNext();
        showing(a, both('a3.png', 'b3.png'), 'Next back to the newest');
        T.eq([a._historyPosition, a._stateManager.getHistoryLength()], [0, 3]);
        T.eq(notified, [], 'no "Wallpaper changed" for stepping through history');
    });
}

T.run('after Previous, Favorite and Swap act on the pictures on screen', () => {
    const a = rotated();
    a._navigatePrevious();
    let copied = null;
    a._favoritesFolder = a.dir + '/favourites';
    a._copyToFavorites = src => { copied = base(src); };
    a._runAction('favorite', 'HDMI-1');
    T.eq(copied, 'b2.png', 'Favorite copies the picture on screen');
    a._swapImages();
    showing(a, both('b2.png', 'a2.png'), 'Swap');
});

T.run('a change made while browsed back stays when Next returns to the newest pictures', () => {
    const a = rotated();
    a._navigatePrevious();
    a._changeMonitorWallpaper('DP-1');
    showing(a, both('a4.png', 'b2.png'), 'Next Image on one monitor: the other stays put');
    a._navigateNext();
    showing(a, both('a4.png', 'b3.png'), 'Next: the other goes back to its newest');
});

T.run('a monitor whose history picture was deleted keeps its picture, on 6.6 too', () => {
    const a = rotated({ legacy: true });
    imports.gi.GLib.unlink(a.dir + '/b2.png');
    a._navigatePrevious();
    showing(a, both('a2.png', 'b3.png'), 'Previous');
});

T.run('a monitor with a Cinnamon slideshow is not written to, so its record stays', () => {
    const a = rotated();
    a.list.items[1].slideshow = true;
    a._stateManager.setMonitorPaused('HDMI-1', true);   // as when the user turns one on
    a._navigatePrevious();
    T.eq([a.list.items[1].slideshow, a.screen()], [true, both('a2.png', 'b3.png')], 'left alone');
    T.eq(recorded(a), both('a2.png', 'b3.png'));
});

T.run('a step that fails records nothing', () => {
    const a = rotated();
    a.list.fail = true;
    a._navigatePrevious();
    T.eq(recorded(a), both('a3.png', 'b3.png'));
});

T.run('a paused monitor keeps the picture it shows when the others move on', () => {
    const a = rotated();
    a._stateManager.setMonitorPaused('HDMI-1', true);
    a._navigatePrevious();
    a._historyPosition = 0;            // as the timer does
    a._changeWallpaper();
    showing(a, both('a4.png', 'b2.png'), 'timer tick');
});

T.run('a reload while browsed back puts back what was on screen', () => {
    const a = rotated();
    a._navigatePrevious();
    a._stateManager.saveSync();
    const b = applet({ dir: a.dir });
    b._startPending = false;
    b._restoreOrStart();
    showing(b, both('a2.png', 'b2.png'), 'after the reload');
});

T.exit();
