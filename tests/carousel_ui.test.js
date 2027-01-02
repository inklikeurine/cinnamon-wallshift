// The carousel itself (modules/CarouselManager.js), run on a stand-in shell
// (support/fakeShell.js): its controls when collapsed (#13), and that opening
// and closing it leaves nothing behind — no actors, chrome, signal handlers or
// pending main-loop sources.
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
const GLib = imports.gi.GLib;
const appletDir = ARGV[0];
imports.searchPath.unshift(ARGV[2] + '/support');
const S = imports.fakeShell;
const { CarouselManager } = S.loadModule(T, appletDir, 'CarouselManager');
const Layout = T.makeRequire(appletDir)('./modules/CarouselLayout');

const MON = { name: 'DP-1', displayName: 'Test', primary: true, x: 0, y: 0, width: 1920, height: 1080 };
const IMAGES = [];
for (let i = 0; i < 300; i++) IMAGES.push('/w/img' + String(i).padStart(3, '0') + '.jpg');

function setup(opts) {
    const o = opts || {};
    const asked = [];
    const thumbCache = {
        ensureThumbnail(path, w, h, cb) { asked.push(path); if (o.thumb) o.thumb(path, w, h, cb); },
    };
    const state = { getMonitorRecord: () => ({ currentImage: IMAGES[150] }) };
    const applet = {
        menu: null,
        favs: new Set(),
        ran: [],
        _folderFor: () => '/w',
        _isFavorite(p) { return this.favs.has(p); },
        _applyImageToMonitor: (m, p) => applet.ran.push(['apply', m, p]),
        _runAction: (id, m) => applet.ran.push([id, m]),
        _updateMenuState() {},
        _fileActions: () => !o.otherPicture,
    };
    const cm = new CarouselManager(state, thumbCache, applet);
    cm.updatePools(new Map([['DP-1', { getImages: () => IMAGES.slice() }]]), null);
    return { cm, applet, asked };
}

// Run the main loop until nothing is pending (the carousel defers layout to idle).
function settle(ms) {
    const loop = new GLib.MainLoop(null, false);
    GLib.timeout_add(GLib.PRIORITY_LOW, ms || 30, () => { loop.quit(); return GLib.SOURCE_REMOVE; });
    loop.run();
}

T.run('collapsed, the tab keeps Favorite and Trash next to expand and close (#13)', () => {
    const { cm, applet } = setup();
    cm.openCarousel(MON);
    settle();
    const c = cm._carousels.get('DP-1');
    const shown = () => [c._collapseBtn, c._favBtn, c._trashBtn, c._closeBtn].map(b => b.actor.visible);
    T.eq(shown(), [true, true, true, true], 'open: all four controls');
    c._collapseBtn.actor.click();
    T.ok(c._collapsed && !c._strip.visible, 'collapse button hides the strip');
    T.eq(shown(), [true, true, true, true], 'collapsed: Favorite and Trash still there');
    T.eq([c._tab.x, c._tab.y], [c._geom.tabCollapsed.x, c._geom.tabCollapsed.y], 'tab sits on the screen edge');
    T.ok(c._favBtn.actor.reactive && c._trashBtn.actor.reactive, 'and they can be clicked');
    c._favBtn.actor.click();
    c._trashBtn.actor.click();
    T.eq(applet.ran, [['favorite', 'DP-1'], ['trash', 'DP-1']], 'collapsed Favorite / Trash act on the current image');
    T.eq(c._collapseBtn.icon.icon_name, Layout.chevron(c._edge, true), 'chevron points out of the edge');
    T.eq(c._collapseBtn.tooltip.text, 'Show thumbnails');
    c._collapseBtn.actor.click();
    T.ok(!c._collapsed && c._strip.visible, 'expand brings the strip back');
    T.eq([c._tab.x, c._tab.y], [c._geom.tabOpen.x, c._geom.tabOpen.y], 'tab back on the strip');
    cm.destroy();
});

T.run('Trash on a carousel whose monitor shows another picture does nothing, and keeps the thumbnail', () => {
    const { cm, applet } = setup({ otherPicture: true });
    cm.openCarousel(MON);
    settle();
    const c = cm._carousels.get('DP-1');
    c._trashBtn.actor.click();
    T.eq([c._images.length, applet.ran], [IMAGES.length, []]);
    cm.destroy();
});

T.run('closing a carousel leaves no actor, chrome, handler or main-loop source behind', () => {
    const src = S.trackSources(GLib);
    try {
        const before = S.alive.size;
        const { cm } = setup();
        const handlersBefore = S.themeContext.handlerCount;
        for (const animate of [false, true]) {
            cm.openCarousel(MON);
            settle();
            const c = cm._carousels.get('DP-1');
            T.ok(S.chrome.size === 2, 'open: strip and tab added as chrome');
            T.ok(c._items.size > 0 && c._items.size <= 80, 'only the visible thumbnails are built (' + c._items.size + ')');
            c._adjustment().value += 5000;            // scroll: builds and drops thumbnails
            c.collapse(); c.expand();
            cm.closeCarousel('DP-1', animate);
            settle(400);                                // past the fade-out
            T.eq(S.chrome.size, 0, (animate ? 'faded' : 'instant') + ' close: chrome removed');
            T.eq(S.alive.size, before, (animate ? 'faded' : 'instant') + ' close: every actor destroyed');
            T.eq(c._adjustment().handlerCount, 0, 'scroll handlers disconnected');
        }
        T.eq(src.pending.size, 0, 'no idle / timeout source left pending');
        cm.destroy();
        T.eq(S.themeContext.handlerCount, handlersBefore - 1, 'manager.destroy() drops its theme handler');
    } finally {
        src.restore();
    }
});

T.exit();
