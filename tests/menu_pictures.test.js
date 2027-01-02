// An action on "this image" only ever touches the picture Wallshift itself put on
// a monitor it rotates: which monitor the menu acts on, what is greyed out, and
// that shortcuts and the carousel are held to the same.
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
imports.searchPath.unshift(ARGV[2] + '/support');
const L = imports.appletLoader;
const { FakeItem, FakeSection } = L;
const { WallshiftApplet, require } = L.load(T, ARGV[0]);
const R = require('./modules/Rotation');
const Actions = require('./modules/Actions');

const MONS = [
    { name: 'DP-1',   displayName: 'ACME 27Q', primary: true },
    { name: 'HDMI-1', displayName: 'Contoso U32' },
    { name: 'DP-2',   displayName: 'Fabrikam 24' },
];
const PICTURE_ROWS = ['Next Image', 'Previous Image', 'Favorite This Image', 'Trash This Image',
                      'Open in Image Viewer'];

// opts: sync, monitors, disabled: [connector], paused: [connector]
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
    a._stateManager = {
        isPaused: () => false,
        isMonitorPaused: n => paused.has(n),
        setMonitorPaused: (n, v) => { v ? paused.add(n) : paused.delete(n); },
        getMonitorRecord: n => ({ currentImage: current[n] }),
        getHistoryAt: i => (i === 1 ? { monitors: {} } : null),
    };
    a.open = new Set();
    a._carouselManager = {
        isOpen: n => a.open.has(n),
        openCarousel: m => a.open.add(m.name),
        closeCarousel: n => a.open.delete(n),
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

T.exit();
