// Keyboard shortcuts (0.3.0, #4): one keybinding setting per command, all unset
// by default; registered with Cinnamon's xlet keybinding manager only once the
// applet has its uuid (after the constructor), re-registered when a setting
// changes, removed when the applet leaves the panel; a shortcut runs the same
// named action as the menu, the carousel one on the monitor under the pointer.
// applet.js is evaluated as in support/appletLoader.js, plus a stand-in for
// Main.keybindingManager and global.get_pointer().
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
const appletDir = ARGV[0];
imports.searchPath.unshift(ARGV[2] + '/support');
const L = imports.appletLoader;
const require = T.makeRequire(appletDir);
const Actions = require('./modules/Actions');
const Utils = require('./modules/Utils');

// ── Stand-ins ──────────────────────────────────────────────────────────────────

// Cinnamon's keybindings.js, reduced to what it does with xlet bindings: one
// entry per uuid::name, replaced on re-registration, dropped for an empty string.
const km = {
    bound: new Map(),     // 'uuid::name' → { accel, callback }
    calls: [],
    addXletHotKey(xlet, name, accel, cb) {
        this.calls.push(['add', xlet._uuid, name, accel]);
        this.bound.delete(xlet._uuid + '::' + name);
        if (!accel) return false;
        this.bound.set(xlet._uuid + '::' + name, { accel, cb });
        return true;
    },
    removeXletHotKey(xlet, name) {
        this.calls.push(['remove', xlet._uuid, name]);
        this.bound.delete(xlet._uuid + '::' + name);
    },
};
let pointer = [0, 0];
globalThis.global.get_pointer = () => [pointer[0], pointer[1], 0];

function loadApplet() {
    const realRequire = T.makeRequire(appletDir);
    const fakeImports = {
        gi: new Proxy({}, { get: (_t, k) => ({ St: L.FakeSt, Clutter: L.FakeClutter, Pango: L.FakePango })[k] || imports.gi[k] }),
        gettext: imports.gettext,
        ui: { applet: { IconApplet: L.FakeIconApplet }, popupMenu: L.FakePopupMenu, settings: {},
              main: { notify() {}, messageTray: { add() {} }, keybindingManager: km },
              messageTray: L.FakeMessageTray },
    };
    const fakeRequire = path => {
        if (path === './modules/CarouselManager') return { CarouselManager: class {} };
        if (path === './modules/MonitorManager')  return { MonitorManager: class {} };
        return realRequire(path);
    };
    const src = T.readFile(appletDir + '/applet.js');
    return new Function('require', 'imports', "'use strict';" + src + '\n;return WallshiftApplet;')(fakeRequire, fakeImports);
}
const WallshiftApplet = loadApplet();

// Two monitors side by side; HDMI-1 is switched off in Wallshift's settings.
const MONS = [
    { name: 'DP-1',   primary: true, x: 0,    y: 0, width: 1920, height: 1080 },
    { name: 'HDMI-1',                x: 1920, y: 0, width: 1280, height: 1024 },
];
function fakeApplet() {
    const a = Object.create(WallshiftApplet.prototype);
    a._destroyed = false;
    a._uuid = null;
    a._shortcutsRegistered = false;
    a._monitorsReady = true;
    a._compositeInProgress = false;
    a._syncMode = false;
    a._monitorConfig = { monitors: { 'HDMI-1': { enabled: false } } };
    a._monitorManager = { getMonitors: () => MONS };
    a._carouselManager = { open: new Set(), isOpen(n) { return this.open.has(n); } };
    a.ran = [];
    a._runAction = (id, mon, value) => { a.ran.push(mon ? [id, mon] : [id]); return true; };
    a._updatePanelIcon = () => {};
    // what Settings.AppletSettings.bind() does: set the property, call back on change
    a.bound = {};
    a._settings = { bind(key, prop, cb) { a.bound[key] = { prop, cb }; } };
    return a;
}
function setShortcut(a, key, value) {
    a[a.bound[key].prop] = value;
    a.bound[key].cb(value);
}
const fire = (a, key) => km.bound.get(a._uuid + '::wallshift-' + key).cb(null, null, null, null);

// ── Tests ──────────────────────────────────────────────────────────────────────

T.run('each shortcut is an unset keybinding setting for a named command (#4)', () => {
    const schema = T.readJson(appletDir + '/settings-schema.json');
    const section = schema.layout['section-shortcuts'];
    T.ok(schema.layout['page-general'].sections.includes('section-shortcuts'), 'section on the General page');
    T.eq(section.title, 'Keyboard shortcuts');
    for (const s of Actions.SHORTCUTS) {
        T.ok(s.action in Actions.ACTIONS, s.key + ' runs ' + s.action);
        T.ok(section.keys.includes(s.key), s.key + ' listed in the section');
        T.eq([schema[s.key].type, schema[s.key].default], ['keybinding', ''], s.key + ': keybinding, unset by default');
        T.ok(schema[s.key].description.length > 0, s.key + ': has a label');
    }
    const ids = Actions.SHORTCUTS.map(s => s.action);
    for (const id of ['next', 'previous', 'pause', 'swap', 'carousel'])
        T.ok(ids.includes(id), 'a shortcut for ' + id);
    T.eq(Actions.SHORTCUTS.find(s => s.action === 'carousel').monitor, 'pointer', 'carousel acts on the monitor under the pointer');
});

T.run('cleanAccelerators: the empty slots the settings widget leaves are dropped', () => {
    T.eq(Utils.cleanAccelerators(''), '');
    T.eq(Utils.cleanAccelerators('::'), '');
    T.eq(Utils.cleanAccelerators('<Super>n::'), '<Super>n');
    T.eq(Utils.cleanAccelerators('::<Super>n'), '<Super>n');
    T.eq(Utils.cleanAccelerators('<Super>n::<Primary><Alt>Right'), '<Super>n::<Primary><Alt>Right');
    T.eq(Utils.cleanAccelerators(undefined), '');
    T.eq(Utils.cleanAccelerators(null), '');
});

T.run('monitorAt finds the monitor containing a point, edges included on the left/top only', () => {
    T.eq(Utils.monitorAt(MONS, 10, 10).name, 'DP-1');
    T.eq(Utils.monitorAt(MONS, 1920, 0).name, 'HDMI-1', 'first pixel of the second monitor');
    T.eq(Utils.monitorAt(MONS, 1919, 1079).name, 'DP-1', 'last pixel of the first');
    T.eq(Utils.monitorAt(MONS, 2500, 1050), null, 'below the shorter monitor');
    T.eq(Utils.monitorAt([], 0, 0), null);
});

T.run('nothing is registered before Cinnamon gives the applet its uuid (#4)', () => {
    km.calls = []; km.bound.clear();
    const a = fakeApplet();
    a._bindSettings();     // records every binding; only the shortcut ones are used here
    setShortcut(a, 'shortcut-next', '<Super>n');
    T.eq(km.calls, [], 'a setting change before on_applet_added_to_panel() registers nothing');
    a._uuid = 'wallshift@inklikeurine';
    a.on_applet_added_to_panel();
    T.eq(km.calls.filter(c => c[0] === 'add').length, Actions.SHORTCUTS.length, 'all registered once added to the panel');
    T.ok(km.calls.every(c => c[1] === 'wallshift@inklikeurine'), 'under the real uuid, never "null"');
    T.eq(km.bound.get('wallshift@inklikeurine::wallshift-shortcut-next').accel, '<Super>n');
    T.eq(km.bound.size, 1, 'unset shortcuts bind nothing');
});

T.run('changing or clearing a shortcut re-registers it; removal unregisters every one (#4)', () => {
    km.calls = []; km.bound.clear();
    const a = fakeApplet();
    a._uuid = 'wallshift@inklikeurine';
    a._bindSettings();
    a.on_applet_added_to_panel();
    setShortcut(a, 'shortcut-pause', '<Super>p::');
    T.eq(km.bound.get(a._uuid + '::wallshift-shortcut-pause').accel, '<Super>p', 'set, empty slot dropped');
    setShortcut(a, 'shortcut-pause', '<Super><Shift>p');
    T.eq(km.bound.get(a._uuid + '::wallshift-shortcut-pause').accel, '<Super><Shift>p', 'changed: replaced');
    setShortcut(a, 'shortcut-pause', '::');
    T.ok(!km.bound.has(a._uuid + '::wallshift-shortcut-pause'), 'cleared: binding gone');
    setShortcut(a, 'shortcut-swap', '<Super>s');
    a._unregisterShortcuts();
    T.eq(km.bound.size, 0, 'nothing left bound');
    const removed = km.calls.filter(c => c[0] === 'remove').map(c => c[2]).sort();
    T.eq(removed, Actions.SHORTCUTS.map(s => 'wallshift-' + s.key).sort(), 'every shortcut name removed');
    km.calls = [];
    a._unregisterShortcuts();
    T.eq(km.calls, [], 'a second removal does nothing');
    a._destroyed = true;
    a._registerShortcuts();
    T.eq(km.calls, [], 'a removed applet never registers again');
});

T.run('on_applet_removed_from_panel() unregisters the shortcuts (#4)', () => {
    const src = T.readFile(appletDir + '/applet.js');
    const body = src.slice(src.indexOf('    on_applet_removed_from_panel('));
    T.ok(body.includes('this._unregisterShortcuts()'), 'removal calls _unregisterShortcuts()');
});

T.run('a shortcut runs its named action; Next / Previous / Swap wait out a composite (#4)', () => {
    km.bound.clear();
    const a = fakeApplet();
    a._uuid = 'wallshift@inklikeurine';
    for (const s of Actions.SHORTCUTS) a['_' + s.key.replace(/-/g, '_')] = '<Super>' + s.action[0];
    a._registerShortcuts();
    fire(a, 'shortcut-next');
    fire(a, 'shortcut-previous');
    fire(a, 'shortcut-pause');
    fire(a, 'shortcut-swap');
    T.eq(a.ran, [['next'], ['previous'], ['pause'], ['swap']]);
    a.ran = [];
    a._compositeInProgress = true;
    fire(a, 'shortcut-next'); fire(a, 'shortcut-previous'); fire(a, 'shortcut-swap');
    fire(a, 'shortcut-pause');
    T.eq(a.ran, [['pause']], 'mid-composite only Pause runs (a held key cannot pile up composites)');
    a._compositeInProgress = false;
    a._monitorsReady = false;
    a.ran = [];
    fire(a, 'shortcut-next');
    T.eq(a.ran, [], 'nothing before the monitors are known');
});

T.run('the carousel shortcut acts on the monitor under the pointer (#4)', () => {
    km.bound.clear();
    const a = fakeApplet();
    a._uuid = 'wallshift@inklikeurine';
    a._shortcut_carousel = '<Super>c';
    a._registerShortcuts();
    a._monitorConfig = { monitors: {} };
    pointer = [100, 100];
    fire(a, 'shortcut-carousel');
    pointer = [2000, 500];
    fire(a, 'shortcut-carousel');
    pointer = [2500, 1060];          // below the shorter right-hand monitor
    fire(a, 'shortcut-carousel');
    T.eq(a.ran, [['carousel', 'DP-1'], ['carousel', 'HDMI-1'], ['carousel', 'DP-1']], 'left, right, gap → primary');
    a.ran = [];
    a._monitorConfig = { monitors: { 'HDMI-1': { enabled: false } } };
    pointer = [2000, 500];
    fire(a, 'shortcut-carousel');
    T.eq(a.ran, [], 'a monitor Wallshift leaves alone gets no carousel');
    a._carouselManager.open.add('HDMI-1');
    fire(a, 'shortcut-carousel');
    T.eq(a.ran, [['carousel', 'HDMI-1']], 'but one already open there can be closed');
});

T.exit();
