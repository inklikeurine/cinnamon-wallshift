// Where an open carousel lands among the panels (modules/CarouselManager.js):
// fixed panels come out of Cinnamon's work area, hideable ones are kept clear,
// each once. Run on a stand-in shell (support/fakeShell.js).
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
const GLib = imports.gi.GLib;
const appletDir = ARGV[0];
imports.searchPath.unshift(ARGV[2] + '/support');
const S = imports.fakeShell;

const TOP = 0, BOTTOM = 1, LEFT = 2, RIGHT = 3;
const POSITIONS = ['top', 'bottom', 'left', 'right'];
const STRIP = 152;          // medium thumbnails: 140 (or 140 wide, portrait) + padding

// The second monitor is to the right of the first; a portrait one for the
// left and right strips.
const LANDSCAPE = [{ x: 0, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 1920, height: 1080 }];
const PORTRAIT  = [{ x: 0, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 1080, height: 1920 }];

// Loaded afresh each time: the module remembers that it has warned.
function manager() {
    const { CarouselManager } = S.loadModule(T, appletDir, 'CarouselManager');
    const thumbCache = { ensureThumbnail() {} };
    const state = { getMonitorRecord: () => null };
    return new CarouselManager(state, thumbCache, null);
}

function settle() {
    const loop = new GLib.MainLoop(null, false);
    GLib.timeout_add(GLib.PRIORITY_LOW, 20, () => { loop.quit(); return GLib.SOURCE_REMOVE; });
    loop.run();
}

function collectWarnings(fn) {
    const warns = [], real = global.logWarning;
    global.logWarning = m => warns.push(m);
    try { fn(); } finally { global.logWarning = real; }
    return warns;
}

// Opens a carousel on monitor `i` and returns its strip and tab, then closes it.
function open(cm, screen, i, edge) {
    const name = 'M' + i;
    cm.setOptions({ edge });
    cm.openCarousel(Object.assign({ name }, screen[i]));
    settle();
    const c = cm._carousels.get(name);
    const out = {
        strip: [c._strip.x, c._strip.y, c._strip.width, c._strip.height],
        collapsed: c._geom.tabCollapsed,
    };
    cm.closeCarousel(name, false);
    return out;
}

// The monitor less `t` on each side named in `sides`.
function inset(m, sides, t) {
    const a = { x: m.x, y: m.y, width: m.width, height: m.height };
    if (sides.includes(TOP))    { a.y += t; a.height -= t; }
    if (sides.includes(BOTTOM)) { a.height -= t; }
    if (sides.includes(LEFT))   { a.x += t; a.width -= t; }
    if (sides.includes(RIGHT))  { a.width -= t; }
    return a;
}

// The strip's rectangle along the edge the setting gives in area `a`.
function stripIn(a, setting, portrait) {
    if (portrait)
        return setting === 'top' ? [a.x, a.y, STRIP, a.height] : [a.x + a.width - STRIP, a.y, STRIP, a.height];
    return setting === 'top' ? [a.x, a.y, a.width, STRIP] : [a.x, a.y + a.height - STRIP, a.width, STRIP];
}

// Every panel edge, on both monitors, at 1x and 2x panel heights, for both
// carousel edge settings.
function everyPlace(hideable) {
    for (const [screen, what] of [[LANDSCAPE, 'landscape'], [PORTRAIT, 'portrait']]) {
        for (const t of [40, 80]) for (const i of [0, 1]) for (const position of [TOP, BOTTOM, LEFT, RIGHT]) {
            S.setScreen(screen, [{ monitor: i, position, thickness: t, hideable }]);
            const cm = manager();
            const portrait = screen[i].height > screen[i].width;
            for (const edge of ['top', 'bottom']) {
                const where = `${what} monitor ${i}, ${POSITIONS[position]} panel ${t}px, carousel ${edge}`;
                T.eq(open(cm, screen, i, edge).strip,
                    stripIn(inset(screen[i], [position], t), edge, portrait), where);
                // The other monitor has no panel: all of it is used.
                const other = 1 - i;
                T.eq(open(cm, screen, other, edge).strip,
                    stripIn(screen[other], edge, screen[other].height > screen[other].width),
                    where + ': the other monitor');
            }
            cm.destroy();
        }
    }
}

T.run('a fixed panel on any edge stays uncovered, on either monitor', () => everyPlace(false));

T.run('a hideable panel on any edge is kept clear once, not twice', () => everyPlace(true));

T.run('fixed and hideable panels together are each left out once', () => {
    S.setScreen(LANDSCAPE, [
        { monitor: 1, position: TOP, thickness: 40, hideable: false },
        { monitor: 1, position: BOTTOM, thickness: 30, hideable: true },
        { monitor: 1, position: LEFT, thickness: 50, hideable: true },
        { monitor: 1, position: RIGHT, thickness: 60, hideable: false },
    ]);
    const cm = manager();
    const a = { x: 1920 + 50, y: 40, width: 1920 - 50 - 60, height: 1080 - 40 - 30 };
    const bottom = open(cm, LANDSCAPE, 1, 'bottom');
    T.eq(bottom.strip, stripIn(a, 'bottom', false));
    T.eq(bottom.collapsed.y, a.y + a.height - 36, 'collapsed tab sits on the hideable panel\'s room');
    T.eq(open(cm, LANDSCAPE, 1, 'top').strip, stripIn(a, 'top', false));
    cm.destroy();
});

T.run('reading a panel\'s size logs nothing (6.8\'s panel.height warns)', () => {
    S.setScreen(LANDSCAPE, [{ monitor: 0, position: BOTTOM, thickness: 40, hideable: true }]);
    const cm = manager();
    const warns = collectWarnings(() => open(cm, LANDSCAPE, 0, 'bottom'));
    T.eq(warns, []);
    cm.destroy();
});

T.run('a work area that cannot be read is logged once, and the whole monitor used', () => {
    S.setScreen(LANDSCAPE, [{ monitor: 0, position: BOTTOM, thickness: 40, hideable: false }]);
    const cm = manager();
    const real = global.workspace_manager;
    global.workspace_manager = { get_workspace_by_index() { throw new Error('no workspace'); } };
    let strips;
    const warns = collectWarnings(() => {
        strips = [open(cm, LANDSCAPE, 0, 'bottom').strip, open(cm, LANDSCAPE, 1, 'bottom').strip,
                  open(cm, LANDSCAPE, 0, 'bottom').strip];
    });
    global.workspace_manager = real;
    T.eq(strips, [0, 1, 0].map(i => stripIn(LANDSCAPE[i], 'bottom', false)));
    T.eq(warns.length, 1, 'one warning for three openings: ' + warns.join(' | '));
    T.ok(/^\[wallshift\].*work area.*no workspace/.test(warns[0] || ''), warns[0]);
    cm.destroy();
});

T.run('a monitor Cinnamon does not list takes no other monitor\'s work area', () => {
    S.setScreen(LANDSCAPE, [{ monitor: 0, position: BOTTOM, thickness: 40, hideable: false }]);
    const cm = manager();
    const stale = [LANDSCAPE[0], { x: 1920, y: 0, width: 1280, height: 720 }];
    let strip;
    const warns = collectWarnings(() => { strip = open(cm, stale, 1, 'bottom').strip; });
    T.eq(strip, stripIn(stale[1], 'bottom', false), 'stays on its own monitor');
    T.eq(warns.length, 1, warns.join(' | '));
    cm.destroy();
});

T.run('an empty work area is not used', () => {
    S.setScreen(LANDSCAPE, [{ monitor: 0, position: BOTTOM, thickness: 40, hideable: false }]);
    const cm = manager();
    const real = global.workspace_manager;
    global.workspace_manager = { get_workspace_by_index: () => ({
        get_work_area_for_monitor: () => ({ x: 0, y: 0, width: 0, height: 0 }) }) };
    let strip;
    const warns = collectWarnings(() => { strip = open(cm, LANDSCAPE, 0, 'bottom').strip; });
    global.workspace_manager = real;
    T.eq(strip, stripIn(LANDSCAPE[0], 'bottom', false), 'the whole monitor');
    T.eq(warns.length, 1, warns.join(' | '));
    cm.destroy();
});

// ── Struts that come after the monitor change (#44) ──────────────────────────

const SMALL = [{ x: 0, y: 0, width: 1024, height: 768 }];
const LARGE = [{ x: 0, y: 0, width: 1920, height: 1080 }];
const PANEL = [{ monitor: 0, position: BOTTOM, thickness: 40, hideable: false }];
const stripOf = c => [c._strip.x, c._strip.y, c._strip.width, c._strip.height];
const images = n => Array.from({ length: n }, (_v, i) => '/w/' + i + '.jpg');

// A carousel opened again after a resolution change, before the struts are set.
function afterChange(list, current) {
    S.setScreen(SMALL, PANEL);
    const { CarouselManager } = S.loadModule(T, appletDir, 'CarouselManager');
    const cm = new CarouselManager({ getMonitorRecord: () => ({ currentImage: current }) },
        { ensureThumbnail() {} }, null);
    cm.updatePools(new Map([['M0', { getImages: () => list.slice() }]]), null);
    cm.openCarousel(Object.assign({ name: 'M0' }, SMALL[0]));
    settle();
    S.setScreen(LARGE, PANEL, true);
    cm.reopenAll([Object.assign({ name: 'M0' }, LARGE[0])]);
    settle();
    return { cm, c: cm._carousels.get('M0') };
}

T.run('struts set after the reopening move the open carousel off the panel', () => {
    const { cm, c } = afterChange(images(100), '/w/20.jpg');
    const adj = c._scrollView.hscroll.adjustment;
    adj.value = 7000;
    const built = [...c._items.values()];
    S.applyStruts();
    settle();
    T.eq(stripOf(c), stripIn(inset(LARGE[0], [BOTTOM], 40), 'bottom', false));
    T.eq(c._tab.y, c._geom.tabOpen.y, 'the tab moved with it');
    T.eq(c._tab.y + 36, c._strip.y);
    T.ok(cm._carousels.get('M0') === c, 'the same carousel');
    T.eq(adj.value, 7000, 'scroll position kept');
    T.eq([...c._items.values()].filter(x => !built.includes(x)).length, 0, 'nothing rebuilt');
    T.eq(c._currentImage, '/w/20.jpg', 'highlighted picture kept');
    cm.destroy();
});

T.run('a work-area signal that changes nothing here moves nothing', () => {
    const { cm, c } = afterChange(images(3), '/w/0.jpg');
    S.applyStruts();
    settle();
    let moves = 0;
    c._strip.set_position = c._tab.set_position = () => moves++;
    S.applyStruts();
    global.display.emit('workareas-changed');
    T.eq(moves, 0);
    cm.destroy();
});

T.run('a collapsed carousel stays collapsed, its tab on the new edge', () => {
    const { cm, c } = afterChange(images(3), '/w/0.jpg');
    c.collapse();
    S.applyStruts();
    T.eq(c._strip.visible, false);
    T.eq(c._tab.y, LARGE[0].height - 40 - 36);
    cm.destroy();
});

T.run('the empty-folder message stays centred', () => {
    S.setScreen(LARGE, PANEL);
    const cm = manager();
    cm.openCarousel(Object.assign({ name: 'M0' }, LARGE[0]));
    settle();
    const c = cm._carousels.get('M0');
    S.setScreen(LARGE, [{ monitor: 0, position: LEFT, thickness: 900, hideable: false }], true);
    S.applyStruts();
    T.eq(c._emptyLabel.x, Math.floor((1020 - c._emptyLabel.width) / 2));
    cm.destroy();
});

T.run('a carousel whose monitor is no longer there waits to be reopened', () => {
    S.setScreen(SMALL, PANEL);
    const cm = manager();
    cm.openCarousel(Object.assign({ name: 'M0' }, SMALL[0]));
    settle();
    const c = cm._carousels.get('M0');
    const before = stripOf(c);
    S.setScreen(LARGE, PANEL, true);
    const warns = collectWarnings(() => S.applyStruts());
    T.eq([stripOf(c), warns], [before, []]);
    cm.destroy();
});

T.run('destroy releases the work-area signal', () => {
    S.setScreen(LARGE, PANEL);
    const before = global.display ? global.display.handlerCount : 0;
    const cm = manager();
    T.eq(global.display.handlerCount, before + 1);
    cm.destroy();
    T.eq(global.display.handlerCount, before);
});

T.exit();
