// An action on "this image" only ever touches the picture Wallshift itself put on
// a monitor it rotates: which monitor the menu acts on, what is greyed out, and
// that shortcuts and the carousel are held to the same.
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
imports.searchPath.unshift(ARGV[2] + '/support');
const L = imports.appletLoader;
const { notified, FakeItem, FakeSection } = L;
const { WallshiftApplet, require } = L.load(T, ARGV[0]);
const R = require('./modules/Rotation');
const BL = require('./modules/BackgroundList');
const Utils = require('./modules/Utils');

const MONS = [
    { name: 'DP-1',   displayName: 'ACME 27Q', primary: true },
    { name: 'HDMI-1', displayName: 'Contoso U32' },
    { name: 'DP-2',   displayName: 'Fabrikam 24' },
];
const PICTURE_ROWS = ['Next Image', 'Previous Image', 'Favorite This Image', 'Trash This Image',
                      'Open in Image Viewer'];

// opts: sync, monitors, disabled: [connector], paused: [connector], slideshow: [connector]
function applet(opts = {}) {
    const a = Object.create(WallshiftApplet.prototype);
    const current = { 'DP-1': '/w/one.jpg', 'HDMI-1': '/w/two.jpg', 'DP-2': '/w/three.jpg' };
    const paused = new Set(opts.paused || []);
    a.disabled = new Set(opts.disabled || []);
    a._destroyed = false;
    a._syncMode = !!opts.sync;
    a._changeInProgress = false;
    a._historyPosition = 0;
    a._monitorConfig = { monitors: Object.fromEntries([...a.disabled].map(n => [n, { enabled: false }])) };
    a._globalFolder = '/w';
    a._favoritesFolder = '/nonexistent-favs';
    a._monitorManager = { getMonitors: () => opts.monitors || MONS };
    a.slideshow = new Set(opts.slideshow || []);
    a._backgroundList = { hasSlideshow: n => a.slideshow.has(n), apply: (m, as, cb) => cb(null) };
    a.history = [];
    a._stateManager = {
        isPaused: () => false,
        isMonitorPaused: n => paused.has(n),
        setMonitorPaused: (n, v) => { v ? paused.add(n) : paused.delete(n); },
        getMonitorRecord: n => ({ currentImage: current[n] }),
        getHistoryAt: i => (i === 1 ? { monitors: {} } : null),
        pushHistory: m => a.history.push(m),
        setMonitorCurrentImage: (n, p) => { current[n] = p; },
        save() {},
    };
    a.open = new Set();
    a._carouselManager = {
        isOpen: n => a.open.has(n),
        openCarousel: m => a.open.add(m.name),
        closeCarousel: n => a.open.delete(n),
        onWallpaperChanged() {},
    };
    a._imagePools = new Map();
    a._syncPool = null;
    a._resetTimer = () => {};
    a._updateTooltip = () => {};
    a.ran = [];
    for (const m of ['_toggleFavorite', '_trashMonitorImage', '_openImageInViewer',
                     '_changeMonitorWallpaper', '_navigateMonitorPrevious'])
        a[m] = arg => a.ran.push([m, arg]);
    a._applyImages = () => { a.ran.push(['apply']); };
    a.menu = { close() {} };
    a._monitorSection = new FakeSection();
    a._nextItem = new FakeItem('icon', 'Next Wallpaper');
    a._prevItem = new FakeItem('icon', 'Previous Wallpaper');
    a._pauseItem = new FakeItem('switch', 'Pause Rotation');
    a._swapItem = new FakeItem('icon', 'Swap Images');
    return a;
}
// Every row of the monitor section, submenus included.
function rows(a) {
    const out = [];
    const walk = list => { for (const i of list) { out.push(i); if (i.menu) walk(i.menu.items); } };
    a._updateMenuState();
    walk(a._monitorSection.items);
    return out;
}
const row = (list, text) => list.find(i => i.text === text);

// ── #55 ────────────────────────────────────────────────────────────────────────

T.run('Sync mode: the menu acts on the primary monitor, unless Wallshift leaves it alone (#55)', () => {
    for (const [disabled, want] of [[[], '/w/one.jpg'], [['DP-1'], '/w/two.jpg']]) {
        const a = applet({ sync: true, disabled });
        const list = rows(a);
        row(list, 'Open in Image Viewer').handlers.activate();
        T.ok(row(list, want.split('/').pop()), 'names ' + want + ' (off: ' + disabled + ')');
        a.ran = [];
        row(list, 'Trash This Image').handlers.activate();
        T.eq(a.ran, [['_trashMonitorImage', want === '/w/one.jpg' ? 'DP-1' : 'HDMI-1']]);
    }
});

T.run('menuMonitor: primary first, and it still names a monitor when none can be used', () => {
    const view = off => ({ slot: n => ({ enabled: !off.includes(n) }) });
    T.eq(R.menuMonitor(view([]), MONS).name, 'DP-1');
    T.eq(R.menuMonitor(view(['DP-1', 'HDMI-1']), MONS).name, 'DP-2');
    T.eq(R.menuMonitor(view(['DP-1', 'HDMI-1', 'DP-2']), MONS).name, 'DP-1');
});

T.run('a monitor disabled in Wallshift: its old picture is out of reach (#55)', () => {
    const a = applet({ disabled: ['HDMI-1'] });
    const sub = rows(a).find(i => i.kind === 'sub' && /HDMI-1/.test(i.text));
    for (const t of PICTURE_ROWS.concat('Carousel')) T.eq(row(sub.menu.items, t).sensitive, false, t + ' greyed out');
    for (const id of ['monitor-next', 'monitor-previous', 'favorite', 'trash', 'open-viewer'])
        T.eq(a._runAction(id, 'HDMI-1'), false, id + ' refused');
    a._runAction('carousel', 'HDMI-1');
    a._applyImageToMonitor('HDMI-1', '/w/x.jpg');      // a carousel pick
    T.eq([a.ran, [...a.open]], [[], []]);
    a.open.add('HDMI-1');
    a._runAction('carousel', 'HDMI-1');
    T.eq([...a.open], [], 'an open one can still be closed');
    a._runAction('trash', 'DP-1');
    T.eq(a.ran, [['_trashMonitorImage', 'DP-1']], 'the other monitors work as before');
});

// ── #49 ────────────────────────────────────────────────────────────────────────

const HERS = ['HDMI-1'];     // the monitor left to Cinnamon's slideshow
const left = more => applet(Object.assign({ paused: HERS, slideshow: HERS }, more));

T.run('a slideshow monitor: picture rows greyed out, Pause stays usable (#49)', () => {
    const a = left();
    const sub = rows(a).find(i => i.kind === 'sub' && /HDMI-1/.test(i.text));
    for (const t of PICTURE_ROWS.concat('Carousel')) T.eq(row(sub.menu.items, t).sensitive, false, t + ' greyed out');
    T.eq(row(sub.menu.items, 'Pause Rotation').sensitive, true);
    T.eq([a._nextItem.sensitive, a._prevItem.sensitive], [true, true], 'the others can still be stepped');
});

T.run('one monitor with a slideshow: the top rows are greyed out too, and refused (#49)', () => {
    const a = left({ monitors: [MONS[1]] });
    const list = rows(a);
    for (const t of ['Favorite This Image', 'Trash This Image', 'Open in Image Viewer', 'Carousel'])
        T.eq(row(list, t).sensitive, false, t);
    T.eq([a._nextItem.sensitive, a._prevItem.sensitive], [false, false]);
    a._navigateNext = a._navigatePrevious = () => a.ran.push(['step']);
    a._monitorsReady = true;
    a._onPanelScroll({ get_scroll_direction: () => 0 });
    a._onShortcut({ action: 'next' });
    T.eq(a.ran, []);
});

T.run('shortcuts and carousel buttons are refused on a slideshow monitor (#49)', () => {
    const a = left();
    for (const id of ['monitor-next', 'monitor-previous', 'favorite', 'trash', 'open-viewer'])
        T.eq(a._runAction(id, 'HDMI-1'), false, id);
    a._monitorUnderPointer = () => MONS[1];
    a._monitorsReady = true;
    a._onShortcut({ action: 'carousel', monitor: 'pointer' });
    a._applyImageToMonitor('HDMI-1', '/w/x.jpg');
    T.eq([a.ran, [...a.open]], [[], []]);
});

T.run('Sync mode: the menu passes over a slideshow monitor (#55, #49)', () => {
    const a = applet({ sync: true, paused: ['DP-1'], slideshow: ['DP-1'] });
    T.eq(rows(a)[0].text, 'Carousel (on Contoso U32 (HDMI-1))');
});

T.run('an open carousel closes when the slideshow comes on, and an open menu is redrawn (#49)', () => {
    const a = applet();
    a.open = new Set(['DP-1', 'HDMI-1']);
    let item = { connector: 'HDMI-1', slideshow: false }, changed;
    const bl = new BL.BackgroundList({ Mode: {}, List: { new: () => ({
        connect: (sig, cb) => { if (sig === 'config-changed') changed = cb; return 1; }, disconnect() {},
        get_monitor_infos: () => [], get_n_items: () => 1, get_item: () => item,
    }) } });
    a._backgroundList = bl;
    bl.onSlideshowChanged = () => a._onSlideshowChanged();
    a.menu.isOpen = true;
    let redrawn = 0;
    a._updateMenuState = () => redrawn++;
    item.slideshow = true;
    changed();
    changed();
    T.eq([[...a.open], redrawn], [['DP-1'], 1]);
    item.slideshow = false;
    changed();
    T.eq(redrawn, 2, 'and when it goes off again');
    T.ok(/_backgroundList\.onSlideshowChanged\s*=/.test(L.load(T, ARGV[0]).src), 'wired');
    bl.destroy();
});

T.run('global changes leave a slideshow monitor out: pictures, history, notice (#49)', () => {
    for (const sync of [false, true]) {
        const a = left({ sync });
        delete a._applyImages;
        a._showNotifications = true;
        a._checkPending = () => {};
        a._scheduleOldPictures = () => {};
        const pool = { next: () => '/w/new.jpg', getCount: () => 5 };
        a._syncPool = sync ? pool : null;
        a._imagePools = new Map(MONS.map(m => [m.name, pool]));
        notified.length = 0;
        a._changeWallpaper();
        a._applyImageToMonitor('DP-1', '/w/picked.jpg');    // a carousel pick
        T.eq(a.history.map(h => Object.keys(h).sort().includes('HDMI-1')), [false, false], 'sync ' + sync);
        T.ok(notified.length === 2 && !notified.some(n => /Contoso/.test(n[1])), 'not named');
        T.eq(a._stateManager.getMonitorRecord('HDMI-1').currentImage, '/w/two.jpg');
    }
});

T.run('every monitor with a slideshow: nothing happens, nothing is stored (#49)', () => {
    const all = MONS.map(m => m.name);
    const a = applet({ sync: true, paused: all, slideshow: all });
    let drawn = 0;
    a._syncPool = { next: () => { drawn++; return '/w/new.jpg'; }, getCount: () => 5 };
    a._navigatePrevious = () => a.ran.push(['previous']);
    a._changeWallpaper();
    T.eq(a._runAction('previous'), false);
    T.eq(a._runAction('next'), false);
    T.eq([drawn, a.ran, a.history], [0, [], []]);
});

T.run('Swap takes two monitors without a slideshow (#49)', () => {
    const view = on => ({ slot: () => ({ enabled: true, scaling: 'zoom' }), current: n => '/w/' + n,
                          isPaused: n => on.includes(n), slideshowOn: n => on.includes(n) });
    T.eq(R.swap(view(['HDMI-1']), MONS).monitorImages, { 'DP-1': '/w/DP-2', 'DP-2': '/w/DP-1' });
    T.eq(R.swap(view(['HDMI-1', 'DP-2']), MONS), null);
    const a = left({ monitors: MONS.slice(0, 2) });
    a._updateMenuState();
    T.eq(a._swapItem.sensitive, false);
});

// ── Trash's notice (#49) ───────────────────────────────────────────────────────

T.run('Trash: "Moved to Trash" only after a move that worked, never for a file already gone', () => {
    const real = Utils.spawnAsync;
    const dir = T.tmpDir('trash');
    T.writeFile(dir + '/here.jpg', 'x');
    for (const [file, code, want] of [['here.jpg', 0, 1], ['here.jpg', 1, 0], ['gone.jpg', 1, 0]]) {
        const a = applet();
        delete a._trashMonitorImage;
        a._stateManager.getMonitorRecord = () => ({ currentImage: dir + '/' + file });
        a._stateManager.addTrashedPath = () => {};
        let finish = null;
        Utils.spawnAsync = (_argv, cb) => { finish = () => cb(null, '', 'no', code); };
        notified.length = 0;
        a._trashMonitorImage('DP-1');
        T.eq(notified.length, 0, file + ': nothing said before the move ends');
        if (finish) finish();
        T.eq(notified.length, want, file + ', exit ' + code);
        T.eq(a.ran, [['_changeMonitorWallpaper', 'DP-1']], 'and the monitor moves on');
    }
    Utils.spawnAsync = real;
});

T.exit();
