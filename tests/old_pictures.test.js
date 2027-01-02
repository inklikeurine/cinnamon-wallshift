// The combined pictures older versions left in ~/.local/share/wallshift/cache/
// are deleted (#43): only those names, only regular files, and none that
// anything still points at. Everything happens in throwaway folders, and
// GSettings runs in memory.
imports.gi.GLib.setenv('GSETTINGS_BACKEND', 'memory', true);   // before any Gio.Settings: never the real desktop
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const appletDir = ARGV[0];
imports.searchPath.unshift(ARGV[2] + '/support');
const L = imports.appletLoader;
const { WallshiftApplet, require } = L.load(T, appletDir);
const OP = require('./modules/OldPictures');
const BackgroundList = require('./modules/BackgroundList').BackgroundList;
const StateManager = require('./modules/StateManager').StateManager;

const OLD = ['current_wallpaper_0.jpg', 'current_wallpaper_1.jpg', 'current_wallpaper.jpg', 'current_wallpaper.png',
             'compositing_1700000000000.jpg', 'current_wallpaper_0.jpg.part', 'current_wallpaper_1.jpg.part'];
const OTHER = ['notes.txt', 'current_wallpaper_2.jpg', 'current_wallpaper_0.jpg.bak', 'Current_wallpaper.jpg',
               'compositing_1.png', 'xcompositing_1.jpg', 'current_wallpaper.jpg.part'];

const exists = p => GLib.file_test(p, GLib.FileTest.EXISTS);
const isLink = p => GLib.file_test(p, GLib.FileTest.IS_SYMLINK);
const uri = p => Gio.File.new_for_path(p).get_uri();
const link = (at, to) => Gio.File.new_for_path(at).make_symbolic_link(to, null);

function cache(names, prefix) {
    const root = T.tmpDir(prefix || 'old-pictures');
    const dir = root + '/cache';
    GLib.mkdir_with_parents(dir, 0o755);
    for (const n of names) T.writeFile(dir + '/' + n, 'x'.repeat(10));
    return { root, dir };
}
const left = dir => exists(dir) ? T.listDir(dir) : null;
const clean = (dir, refs) => new Promise(resolve =>
    OP.cleanUp(dir, typeof refs === 'function' ? refs : () => refs, new Gio.Cancellable(), resolve));

T.runAsync('each old picture is deleted; other and similar names stay, and so does the folder (#43)', async () => {
    const { dir } = cache(OLD.concat(OTHER));
    const result = await clean(dir, []);
    T.eq(result, { removed: OLD.length, bytes: OLD.length * 10, kept: 0, failed: 0 });
    T.eq(left(dir), OTHER.slice().sort());
});

T.runAsync('a symlink and a folder with an old name stay, and what they hold (#43)', async () => {
    const { root, dir } = cache(['current_wallpaper_1.jpg']);
    T.writeFile(root + '/photo.jpg', 'mine');
    link(dir + '/current_wallpaper_0.jpg', root + '/photo.jpg');
    GLib.mkdir_with_parents(dir + '/compositing_dir.jpg', 0o755);
    T.writeFile(dir + '/compositing_dir.jpg/current_wallpaper.png', 'x');
    await clean(dir, []);
    T.eq(left(dir), ['compositing_dir.jpg', 'current_wallpaper_0.jpg']);
    T.ok(isLink(dir + '/current_wallpaper_0.jpg') && exists(root + '/photo.jpg'), 'the link and its target');
    T.ok(exists(dir + '/compositing_dir.jpg/current_wallpaper.png'), 'no recursing');
});

T.runAsync('a cache folder that is itself a symlink is left alone (#43)', async () => {
    const { root, dir } = cache(['current_wallpaper_0.jpg']);
    link(root + '/link', dir);
    await clean(root + '/link', []);
    T.eq(left(dir), ['current_wallpaper_0.jpg']);
    T.ok(isLink(root + '/link'));
});

T.runAsync('a file something points at stays, however it is written (#43)', async () => {
    const { root, dir } = cache(OLD, 'old pictures ü');
    link(root + '/via link', dir);
    const result = await clean(dir, [
        uri(dir + '/current_wallpaper_0.jpg'),                     // %20 and %C3%BC
        dir + '/current_wallpaper_1.jpg',                          // a path
        uri(root + '/via link/current_wallpaper.jpg'),             // through a symlink
        'file://' + dir + '/current_wallpaper.png',                // not encoded
        '', null, undefined, 'file:///nowhere/at/all.jpg', uri(dir + '/notes.txt/x'),
    ]);
    T.ok(uri(dir).includes('%20') && uri(dir).includes('%C3%BC'), 'the addresses really are encoded');
    T.eq([result.removed, result.kept], [3, 4]);
    T.eq(left(dir), ['current_wallpaper.jpg', 'current_wallpaper.png',
                     'current_wallpaper_0.jpg', 'current_wallpaper_1.jpg']);
});

T.runAsync('the folder named as a source keeps everything in it (#43)', async () => {
    const { dir } = cache(OLD);
    await clean(dir, ['directory://' + dir]);
    T.eq(left(dir), OLD.slice().sort());
});

T.runAsync('what is in use can\'t be told: nothing is deleted (#43)', async () => {
    const { root, dir } = cache(OLD);
    link(root + '/loop', root + '/loop');
    for (const refs of [() => null, () => { throw new Error('boom'); }, [root + '/loop/a.jpg']])
        T.eq(await clean(dir, refs), null);
    T.eq(left(dir), OLD.slice().sort());
});

T.runAsync('an emptied folder is removed, an empty one too; none is no work at all (#43)', async () => {
    const a = cache(OLD);
    await clean(a.dir, []);
    T.eq(left(a.dir), null, 'emptied');
    const b = cache([]);
    await clean(b.dir, () => { throw new Error('not asked'); });
    T.eq(left(b.dir), null, 'empty');
    let asked = false;
    const result = await clean(b.dir, () => { asked = true; return []; });
    T.eq([result.removed, asked, left(b.dir)], [0, false, null], 'no folder: nothing read, nothing made');
    const c = cache(['notes.txt']);
    await clean(c.dir, () => { asked = true; return []; });
    T.eq([asked, left(c.dir)], [false, ['notes.txt']], 'nothing old in it: nothing read');
});

T.runAsync('cancelled: nothing is deleted and nothing is reported (#43)', async () => {
    const { dir } = cache(OLD);
    const cancellable = new Gio.Cancellable();
    let called = false;
    OP.cleanUp(dir, () => [], cancellable, () => { called = true; });
    cancellable.cancel();
    await new Promise(r => GLib.timeout_add(GLib.PRIORITY_LOW, 300, () => { r(); return GLib.SOURCE_REMOVE; }));
    T.eq([called, left(dir)], [false, OLD.slice().sort()]);
});

// ── The applet: where the references come from ────────────────────────────────

const settings = id => new Gio.Settings({ schema_id: id });
const bg = settings('org.cinnamon.desktop.background');

// The old pictures in `root`/cache, with an applet looking at a loaded wallpaper
// list that shows `shown`.
function applet(shown, prefix) {
    const { root, dir } = cache(OLD, prefix);
    bg.reset('picture-uri');
    bg.reset('picture-uri-list');
    const items = shown(dir).map(picture_uri => ({ picture_uri, slideshow_source: '' }));
    const list = Object.assign(Object.create(BackgroundList.prototype), {
        _pending: null,
        _list: { get_monitor_infos: () => items.map((_i, n) => ({ connector: 'DP-' + n })),
                 get_n_items: () => items.length, get_item: i => items[i] },
        destroy() {},
    });
    const a = Object.create(WallshiftApplet.prototype);
    const sm = new StateManager(root);
    sm.load();
    Object.assign(a, { _stateDir: root, _stateManager: sm, _backgroundList: list, _latestImages: {},
        _imagePools: new Map(), _syncPool: null, _monitorConfig: { monitors: {} }, _globalFolder: '',
        _favoritesFolder: root + '/favorites', _oldPicturesCancel: new Gio.Cancellable(),
        _oldPicturesTimerId: 0, _destroyed: false });
    return { a, root, dir };
}
const run = a => new Promise(resolve => a._cleanOldPictures(resolve));
const without = (...kept) => kept.slice().sort();
const entry = (connector, path) => ({ connector: new GLib.Variant('s', connector),
                                      'picture-uri': new GLib.Variant('s', uri(path)) });

T.runAsync('applet: the list and an unplugged monitor\'s entry keep their file (#43)', async () => {
    const { a, dir } = applet(d => [uri(d + '/current_wallpaper_0.jpg')], 'old applet é');
    bg.set_value('picture-uri-list', new GLib.Variant('aa{sv}', [entry('HDMI-9', dir + '/current_wallpaper_1.jpg')]));
    await run(a);
    T.eq(left(dir), without('current_wallpaper_0.jpg', 'current_wallpaper_1.jpg'));
});

// 0.4.0 wrote picture-uri, and nothing clears it after an upgrade.
T.runAsync('applet: picture-uri keeps its file only while Cinnamon\'s list is empty (#43)', async () => {
    for (const filled of [false, true]) {
        const { a, dir } = applet(() => ['']);
        bg.set_string('picture-uri', uri(dir + '/current_wallpaper_0.jpg'));
        if (filled) bg.set_value('picture-uri-list', new GLib.Variant('aa{sv}', [entry('DP-0', '/w/a.jpg')]));
        await run(a);
        T.eq(left(dir), filled ? null : ['current_wallpaper_0.jpg'], filled ? 'list filled' : 'list empty');
    }
});

T.run('only Cinnamon\'s own wallpaper settings are opened (#43)', () => {
    const lookup = Gio.SettingsSchemaSource.prototype.lookup, asked = [];
    Gio.SettingsSchemaSource.prototype.lookup = function(id, recursive) { asked.push(id); return lookup.call(this, id, recursive); };
    try { OP.storedReferences(); }
    finally { Gio.SettingsSchemaSource.prototype.lookup = lookup; }
    T.eq(asked, ['org.cinnamon.desktop.background']);
});

T.runAsync('applet: saved current images, history, and a chosen folder above keep their files (#43)', async () => {
    const { a, root, dir } = applet(() => ['']);
    a._stateManager.setMonitorCurrentImage('unplugged', dir + '/current_wallpaper_0.jpg');
    a._stateManager.pushHistory({ 'DP-0': dir + '/current_wallpaper_1.jpg' });
    a._stateManager.pushHistory({ 'DP-0': '/w/a.jpg' });
    a._syncPool = { getImages: () => [dir + '/current_wallpaper.jpg', '/w/b.jpg'] };
    await run(a);
    T.eq(left(dir), without('current_wallpaper_0.jpg', 'current_wallpaper_1.jpg', 'current_wallpaper.jpg'));
    a._stateManager.saveSync();
});

T.runAsync('applet: the old folder chosen as favorites or wallpaper folder keeps everything (#43)', async () => {
    for (const choose of [(a, d) => { a._favoritesFolder = d; }, (a, d) => { a._globalFolder = d; },
                          (a, d) => { a._monitorConfig = { monitors: { 'DP-7': { folder: d } } }; }]) {
        const { a, dir } = applet(() => ['']);
        choose(a, dir);
        await run(a);
        T.eq(left(dir), OLD.slice().sort());
    }
});

T.runAsync('applet: an unloaded list, a waiting change or unreadable state deletes nothing (#43)', async () => {
    const spoil = [
        a => { a._backgroundList = null; },
        a => { a._backgroundList._list.get_monitor_infos = () => []; },
        a => { a._backgroundList._pending = {}; },
        (a, root) => {
            T.writeFile(root + '/state.json', '{ half');
            a._stateManager = new StateManager(root);
            a._stateManager.load();
        },
    ];
    for (const s of spoil) {
        const { a, root, dir } = applet(() => ['']);
        s(a, root);
        T.eq(await run(a), null);
        T.eq(left(dir), OLD.slice().sort());
    }
    const ok = applet(() => ['']);      // and with none of that, they go
    await run(ok.a);
    T.eq(left(ok.dir), null);
});

T.run('applet: scheduled once, and removing the applet stops it (#43)', () => {
    const { a, dir } = applet(() => ['']);
    a._oldPicturesCancel = null;
    a._scheduleOldPictures();
    const id = a._oldPicturesTimerId, cancellable = a._oldPicturesCancel;
    a._scheduleOldPictures();
    T.ok(id > 0 && a._oldPicturesTimerId === id, 'one timer');
    const context = GLib.MainContext.default();
    T.ok(context.find_source_by_id(id), 'pending');
    a._stateManager = null;
    a.on_applet_removed_from_panel();
    T.ok(!context.find_source_by_id(id), 'the timer is gone');
    T.ok(cancellable.is_cancelled());
    a._cleanOldPictures();
    T.eq(left(dir), OLD.slice().sort());
});

T.run('applet: a successful wallpaper change schedules it, a failed one does not (#43)', () => {
    for (const [error, scheduled] of [[null, true], [new Error('no'), false]]) {
        let asked = false;
        const a = Object.create(WallshiftApplet.prototype);
        Object.assign(a, { _destroyed: false, _historyPosition: 0, _showNotifications: false,
            _backgroundList: { apply: (_m, _a, cb) => cb(error), hasSlideshow: () => false },
            _stateManager: { save() {} }, _carouselManager: {}, _managedNames: () => [],
            _updateTooltip() {}, _scheduleOldPictures() { asked = true; } });
        a._applyImages([], {}, false, null);
        T.eq(asked, scheduled);
    }
});

T.exit();
