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
    a._backgroundList = { hasSlideshow: n => a.slideshow.has(n), shows: () => true, apply: (m, as, cb) => cb(null) };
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

T.run('a monitor disabled in Wallshift: Next, Previous and the carousel work as before (#55)', () => {
    const a = applet({ disabled: ['HDMI-1'] });
    const sub = rows(a).find(i => i.kind === 'sub' && /HDMI-1/.test(i.text));
    for (const t of PICTURE_ROWS) T.eq(row(sub.menu.items, t).sensitive, true, t);
    row(sub.menu.items, 'Next Image').handlers.activate();
    row(sub.menu.items, 'Previous Image').handlers.activate();
    const c = row(sub.menu.items, 'Carousel');
    c.state = true;
    c.handlers.toggled();
    T.eq([a.ran, [...a.open]],
        [[['_changeMonitorWallpaper', 'HDMI-1'], ['_navigateMonitorPrevious', 'HDMI-1']], ['HDMI-1']]);
    a.ran = [];
    a._applyImageToMonitor('HDMI-1', '/w/x.jpg');      // Previous, or a carousel pick, reaching the wallpaper
    T.eq(a.ran, [['apply']]);
});

T.run('the carousel shortcut still refuses a monitor disabled in Wallshift', () => {
    const a = applet({ disabled: ['HDMI-1'] });
    a._monitorsReady = true;
    a._monitorUnderPointer = () => MONS[1];
    a._onShortcut({ action: 'carousel', monitor: 'pointer' });
    T.eq([...a.open], []);
});

// ── Favorite, Trash and the viewer act on the picture on screen ────────────────

const FILE_ROWS = ['Favorite This Image', 'Trash This Image', 'Open in Image Viewer'];
const uri = path => imports.gi.Gio.File.new_for_path(path).get_uri();

// The real BackgroundList over a stand-in for Cinnamon's, one entry per monitor,
// with real files. `names`: the file each monitor's picture has.
function onScreen(names = ['old-a.jpg', 'old-b.jpg']) {
    const dir = T.tmpDir('screen');
    const mons = MONS.slice(0, names.length);
    const a = applet({ monitors: mons });
    const files = names.map(n => dir + '/' + n);
    const items = mons.map((m, i) => {
        T.writeFile(files[i], 'x');
        return { connector: m.name, picture_uri: uri(files[i]), picture_options: 'zoom', slideshow: false };
    });
    const handlers = {};
    const list = {
        items, loaded: true, mode: 0,
        connect: (sig, cb) => { handlers[sig] = cb; return 1; }, disconnect() {},
        get_monitor_infos: () => (list.loaded ? items.map(i => ({ connector: i.connector })) : []),
        get_n_items: () => items.length, get_item: i => items[i] || null,
        get_mode: () => list.mode, set_mode() {}, save() {}, save_pictures() {},
    };
    const bl = new BL.BackgroundList({ Mode: { INDEPENDENT: 0, MIRROR: 1, SPANNED: 2 }, List: { new: () => list } });
    bl.onShownChanged = () => a._onShownChanged();
    a._backgroundList = bl;
    const record = Object.fromEntries(mons.map((m, i) => [m.name, files[i]]));
    a._stateManager.getMonitorRecord = n => ({ currentImage: record[n] });
    a._stateManager.addTrashedPath = () => {};
    a._stateManager.setMonitorCurrentImage = (n, p) => { record[n] = p; };
    delete a._trashMonitorImage;
    delete a._openImageInViewer;
    const emit = sig => { if (handlers[sig]) handlers[sig](list); };
    const exists = p => imports.gi.GLib.file_test(p, imports.gi.GLib.FileTest.EXISTS);
    return { a, bl, list, items, files, dir, emit, exists, record };
}
// `gio trash` stands in as a plain delete of the file it is given.
function withTrash(fn) {
    const real = Utils.spawnAsync;
    Utils.spawnAsync = (argv, cb) => { imports.gi.GLib.unlink(argv[2]); cb(null, '', '', 0); };
    try { fn(); } finally { Utils.spawnAsync = real; }
}
const greyed = a => {
    const list = rows(a);
    const sub = list.find(i => i.kind === 'sub');
    return FILE_ROWS.map(t => !row(sub ? sub.menu.items : list, t).sensitive);
};
const ALL = [true, true, true], NONE = [false, false, false];

T.run('slideshow turned off without resuming: Trash leaves Wallshift\'s older picture alone', () => withTrash(() => {
    const s = onScreen();
    s.a._stateManager.setMonitorPaused('DP-1', true);
    s.items[0].slideshow = true;
    s.emit('config-changed');
    T.writeFile(s.dir + '/slide.jpg', 'x');
    s.items[0].picture_uri = uri(s.dir + '/slide.jpg');      // the slideshow's picture
    s.emit('picture-uri-changed');
    s.items[0].slideshow = false;                            // turned off in Cinnamon
    s.emit('config-changed');
    T.eq(greyed(s.a), ALL);
    for (const id of ['favorite', 'trash', 'open-viewer']) T.eq(s.a._runAction(id, 'DP-1'), false, id);
    T.ok(s.exists(s.files[0]), 'the old file is still there');
}));

T.run('a wallpaper picked by hand in Cinnamon: Trash leaves Wallshift\'s picture alone', () => withTrash(() => {
    const s = onScreen();
    T.eq(greyed(s.a), NONE, 'before');
    s.items[0].picture_uri = uri(s.dir + '/mine.jpg');
    s.emit('picture-uri-changed');
    T.eq(s.a._runAction('trash', 'DP-1'), false);
    T.eq(greyed(s.a), ALL);
    T.ok(s.exists(s.files[0]), 'the file is still there');
    T.eq(s.a._runAction('trash', 'HDMI-1'), true, 'the other monitor is not affected');
    T.ok(!s.exists(s.files[1]));
}));

T.run('a name with spaces, %, # and non-ASCII letters still matches, however the URI is written', () => withTrash(() => {
    const s = onScreen(['a b 100% #1 \u00e9\u00fc.jpg']);
    T.eq(greyed(s.a), NONE);
    s.items[0].picture_uri = s.items[0].picture_uri.replace('file://', 'file://localhost').replace(/%C3%A9/, '%c3%a9');
    T.eq(greyed(s.a), NONE, 'another spelling of the same file');
    T.eq(s.a._runAction('trash', 'DP-1'), true);
    T.ok(!s.exists(s.files[0]));
}));

T.run('a wallpaper list that cannot be read refuses', () => withTrash(() => {
    const cases = {
        'not loaded':     s => { s.list.loaded = false; },
        'a write waiting': s => { s.list.mode = 1; s.bl.apply(MONS, {}, () => {}); },
        'no entry':       s => { s.items[0].connector = ''; },
        'no picture':     s => { s.items[0].picture_uri = ''; },
    };
    for (const [what, spoil] of Object.entries(cases)) {
        const s = onScreen();
        spoil(s);
        T.eq(s.a._runAction('trash', 'DP-1'), false, what);
        T.ok(s.exists(s.files[0]), what + ': the file is still there');
        s.bl.destroy();
    }
}));

T.run('an open menu follows a pick made in Cinnamon, and a finished write', () => {
    const s = onScreen();
    s.a.menu.isOpen = true;
    const seen = [];
    s.a._updateMenuState = () => seen.push(s.a._fileActions('DP-1'));
    s.emit('picture-uri-changed');
    seen.length = 0;
    s.items[0].picture_uri = uri(s.dir + '/mine.jpg');
    s.emit('picture-uri-changed');
    T.eq(seen, [false], 'greyed by the pick');
    // Wallshift's own write, while the list waits: the menu is redrawn once it is done.
    seen.length = 0;
    delete s.a._applyImages;
    s.a._wallpaperChanged = (_m, as) => s.a._stateManager.setMonitorCurrentImage('DP-1', as['DP-1'].path);
    s.a._checkPending = () => {};
    s.list.loaded = false;
    s.a._applyImages(MONS.slice(0, 2), { 'DP-1': { path: s.files[0], scaling: 'zoom' } }, false, null);
    s.list.loaded = true;
    s.emit('monitors-changed');
    T.eq(seen[seen.length - 1], true, 'usable again');
});

T.run('the list\'s pictures are watched', () => {
    const ctor = L.load(T, ARGV[0]).src;
    T.ok(/_backgroundList\.onShownChanged\s*=/.test(ctor), 'wired');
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
    bl.onShownChanged = () => a._onShownChanged();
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

// ── A redraw of an open menu keeps the user's place ────────────────────────────

globalThis.global = { stage: L.stage };
const subOf = (a, c) => a._monitorSection.items.find(i => i.kind === 'sub' && i.text.includes(c));
const expanded = a => a._monitorSection.items.filter(i => i.menu && i.menu.isOpen).map(i => i.text);
// Two monitors, the menu open and HDMI-1's submenu expanded.
function opened() {
    const s = onScreen();
    L.stage.focus = null;
    L.stage.lost = false;
    s.a.menu = new FakeSection();
    s.a.menu.isOpen = true;
    s.a._updateMenuState(true);
    s.emit('picture-uri-changed');
    subOf(s.a, 'HDMI-1').menu.open(true);
    s.change = () => {
        s.items[1].picture_uri = uri(s.dir + '/mine.jpg');
        s.emit('picture-uri-changed');
    };
    return s;
}

T.run('a redraw of an open menu leaves the expanded submenu expanded, without animation', () => {
    const s = opened();
    const before = subOf(s.a, 'HDMI-1');
    s.change();
    const after = subOf(s.a, 'HDMI-1');
    T.ok(after !== before, 'redrawn');
    T.eq(expanded(s.a), [after.text]);
    T.eq(after.menu.animated, false);
    T.eq(row(after.menu.items, 'Trash This Image').sensitive, false, 'rows evaluated again');
});

T.run('a monitor that has gone leaves every submenu closed', () => {
    const s = opened();
    const three = { name: 'DP-2', displayName: 'Fabrikam 24' };
    s.a._monitorManager = { getMonitors: () => [MONS[0], three] };
    s.a._refreshOpenMenu();
    T.eq(expanded(s.a), []);
});

T.run('opening the menu afresh starts with every submenu closed', () => {
    const s = opened();
    let handler = null;
    s.a.menu = new FakeSection();
    s.a.menu.connect = (_sig, cb) => { handler = cb; };
    const section = s.a._monitorSection;
    s.a._buildMenu();
    s.a._monitorSection = section;
    s.a.menu.isOpen = true;           // as Cinnamon has it by the time it says "open"
    handler(s.a.menu, true);
    T.eq(expanded(s.a), []);
});

T.run('the keyboard focus moves off a row before it goes, and back to the same command', () => {
    const s = opened();
    const trash = () => row(subOf(s.a, 'HDMI-1').menu.items, 'Trash This Image');
    const next = () => row(subOf(s.a, 'HDMI-1').menu.items, 'Next Image');
    next().actor.grab_key_focus();
    s.change();
    T.eq([L.stage.lost, L.stage.focus === next().actor], [false, true]);
    // Back on a command that is now greyed out: the focus stays on the menu.
    s.items[1].picture_uri = uri(s.files[1]);
    s.emit('picture-uri-changed');
    trash().actor.grab_key_focus();
    s.change();
    T.eq([L.stage.lost, L.stage.focus === s.a.menu.actor], [false, true]);
    // The monitor's own row, and a row outside the rebuilt part.
    subOf(s.a, 'HDMI-1').actor.grab_key_focus();
    s.a._refreshOpenMenu();
    T.ok(L.stage.focus === subOf(s.a, 'HDMI-1').actor, 'submenu row');
    s.a._nextItem.actor.grab_key_focus();
    s.a._refreshOpenMenu();
    T.ok(L.stage.focus === s.a._nextItem.actor, 'left where it is');
});

T.run('a write that ends after the applet is removed does not redraw the menu', () => {
    const a = applet();
    delete a._applyImages;
    let done = null, redrawn = 0;
    a._backgroundList.apply = (_m, _as, cb) => { done = cb; };
    a._refreshOpenMenu = () => redrawn++;
    a._applyImages(MONS, {}, false, null);
    a._destroyed = true;
    done(null);
    done(new Error('late'));
    T.eq(redrawn, 0);
});

T.exit();
