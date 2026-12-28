// An open carousel stays behind the panels' menus (#45). Cinnamon opens a panel
// menu just below the panels in Main.uiGroup, so the strip and tab must be
// below them too, and still above the windows. Run on a stand-in shell
// (support/fakeShell.js).
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
const appletDir = ARGV[0];
imports.searchPath.unshift(ARGV[2] + '/support');
const S = imports.fakeShell;

const MONITOR = { x: 0, y: 0, width: 1920, height: 1080 };
const ui = S.Main.uiGroup;

// Two panels, with something else of Cinnamon's between them.
function screen() {
    S.setScreen([MONITOR], [{ monitor: 0, position: 0, thickness: 40 },
                            { monitor: 0, position: 1, thickness: 40 }]);
    const panels = S.Main.panelManager.getPanels().map(p => p.actor);
    const other = {};
    ui.add(other);
    ui.add(panels[1]);
    global.menuStack = [];
    return { panels, other };
}

// A panel menu as Cinnamon opens it: just below the panels.
function openMenu(panels) {
    const menu = { actor: {} };
    ui.add(menu.actor);
    const lowest = ui.get_children().find(c => panels.includes(c));
    ui.set_child_below_sibling(menu.actor, lowest);
    global.menuStack.push(menu);
    return menu.actor;
}

function openCarousel() {
    const { CarouselManager } = S.loadModule(T, appletDir, 'CarouselManager');
    const cm = new CarouselManager({ getMonitorRecord: () => null }, { ensureThumbnail() {} }, null);
    cm.openCarousel(Object.assign({ name: 'M0' }, MONITOR));
    const c = cm._carousels.get('M0');
    return { cm, strip: c._strip, tab: c._tab };
}

const at = actor => ui.get_children().indexOf(actor);
const below = (a, b, what) => T.ok(at(a) >= 0 && at(a) < at(b), what);

T.run('a menu opened after the carousel is in front of it', () => {
    const { panels } = screen();
    const { cm, strip, tab } = openCarousel();
    const menu = openMenu(panels);
    below(S.windowGroup, strip, 'strip above the windows');
    below(strip, tab, 'tab above the strip');
    below(tab, menu, 'menu above the tab');
    panels.forEach((p, i) => below(tab, p, 'below panel ' + i));
    cm.destroy();
});

T.run('a carousel opened while a menu is open goes behind the menu', () => {
    const { panels } = screen();
    const menu = openMenu(panels);
    const { cm, strip, tab } = openCarousel();
    below(S.windowGroup, strip, 'strip above the windows');
    below(strip, tab, 'tab above the strip');
    below(tab, menu, 'menu above the tab');
    cm.destroy();
});

T.run('if the carousel cannot be moved it still opens, with one warning', () => {
    screen();
    const move = ui.set_child_below_sibling, log = global.logWarning, warns = [];
    ui.set_child_below_sibling = () => { throw new Error('no such call'); };
    global.logWarning = m => warns.push(m);
    let c;
    try { c = openCarousel(); } finally { ui.set_child_below_sibling = move; global.logWarning = log; }
    T.ok(at(c.strip) >= 0 && at(c.tab) >= 0, 'strip and tab are on screen');
    T.eq(warns.length, 1, 'one warning for two actors: ' + warns.join(' | '));
    T.ok(/^\[wallshift\].*menus.*no such call/.test(warns[0] || ''), warns[0]);
    c.cm.destroy();
});

T.exit();
