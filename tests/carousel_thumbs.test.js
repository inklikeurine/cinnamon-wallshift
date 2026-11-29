// Carousel thumbnails off the main loop (#8): a cached thumbnail is read and
// decoded in the background, and shows once that is done; thumbnails dropped
// while loading are cancelled; an unreadable cache file is made again once.
// ThumbnailCache looks at a cache file on disk once per session.
// CarouselManager runs on the stand-in shell (support/fakeShell.js).
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
const GLib = imports.gi.GLib;
const GdkPixbuf = imports.gi.GdkPixbuf;
const appletDir = ARGV[0];
imports.searchPath.unshift(ARGV[2] + '/support');
const S = imports.fakeShell;
const { CarouselManager } = S.loadModule(T, appletDir, 'CarouselManager');
const require = T.makeRequire(appletDir);
const ThumbnailCache = require('./modules/ThumbnailCache').ThumbnailCache;

const dir = T.tmpDir('carousel-thumbs');
function jpeg(name, w, h) {
    const pb = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, w, h);
    pb.fill(0x336699ff);
    pb.savev(dir + '/' + name, 'jpeg', ['quality'], ['85']);
    return dir + '/' + name;
}
const GOOD = jpeg('thumb.jpg', 250, 140);
const BAD = dir + '/bad.jpg';
T.writeFile(BAD, 'not a jpeg');

const MON = { name: 'DP-1', primary: true, x: 0, y: 0, width: 1920, height: 1080 };
const IMAGES = [];
for (let i = 0; i < 200; i++) IMAGES.push('/w/p' + String(i).padStart(3, '0') + '.jpg');

function setup(cacheFile) {
    const cache = {
        asked: [], invalidated: [],
        ensureThumbnail(path, w, h, cb) { this.asked.push(path); cb(null, cacheFile(path)); },
        invalidate(p) { this.invalidated.push(p); },
    };
    const applet = { menu: null, _folderFor: () => '/w', _isFavorite: () => false, _updateMenuState() {} };
    const cm = new CarouselManager({ getMonitorRecord: () => ({ currentImage: IMAGES[0] }) }, cache, applet);
    cm.updatePools(new Map([['DP-1', { getImages: () => IMAGES.slice() }]]), null);
    return { cm, cache };
}
const shown = item => item._frame.children.some(ch => ch.content && ch.content.data);
function settle(ms) {
    const loop = new GLib.MainLoop(null, false);
    GLib.timeout_add(GLib.PRIORITY_LOW, ms || 50, () => { loop.quit(); return GLib.SOURCE_REMOVE; });
    loop.run();
}
// Warnings the carousel logs (Utils.warn → global.logWarning), collected.
function quietly(fn) {
    const warns = [];
    const real = global.logWarning;
    global.logWarning = m => warns.push(m);
    try { fn(); } finally { global.logWarning = real; }
    return warns;
}

T.run('a cached thumbnail is decoded in the background, then shown (#8)', () => {
    const { cm } = setup(() => GOOD);
    cm.openCarousel(MON);
    const c = cm._carousels.get('DP-1');
    const items = [...c._items.values()];
    T.ok(items.length > 0, 'thumbnails built');
    T.eq(items.filter(shown).length, 0, 'none decoded on the main loop while the strip was built');
    settle(300);
    T.eq([...c._items.values()].filter(shown).length, c._items.size, 'every built thumbnail shown once loaded');
    T.ok([...c._items.values()].every(i => !i._placeholder.visible), 'placeholders hidden');
    const img = [...c._items.values()][0]._frame.children.find(ch => ch.content).content.data;
    T.eq([img.w, img.h], [244, 134], 'decoded straight at the inner size (border excluded)');
    cm.destroy();
    const src = T.readFile(appletDir + '/modules/CarouselManager.js');
    T.ok(!/new_from_file/.test(src), 'no synchronous image load left in the carousel');
});

T.run('thumbnails dropped while loading are cancelled quietly (#8)', () => {
    const { cm } = setup(() => GOOD);
    let items;
    const warns = quietly(() => {
        cm.openCarousel(MON);
        items = [...cm._carousels.get('DP-1')._items.values()];
        cm.closeCarousel('DP-1', false);
        settle(300);
    });
    T.ok(items.length > 0 && items.every(i => !i.alive), 'all dropped');
    T.eq(items.filter(shown).length, 0, 'no texture made for a dropped thumbnail');
    T.ok(items.every(i => i._cancellable === null), 'their loads were cancelled');
    T.eq(warns, [], 'a cancelled load is not an error');
    cm.destroy();
});

T.run('an unreadable cache file is invalidated and made again, once (#8)', () => {
    const tries = new Map();
    const { cm, cache } = setup(path => {
        const n = (tries.get(path) || 0) + 1;
        tries.set(path, n);
        return path === IMAGES[0] && n === 1 ? BAD : (path === IMAGES[1] ? BAD : GOOD);
    });
    let c;
    const warns = quietly(() => {
        cm.openCarousel(MON);
        c = cm._carousels.get('DP-1');
        settle(1200);                   // load, fail, wait 500 ms, retry, load
    });
    T.ok(cache.invalidated.includes(BAD), 'the bad file is handed back to the cache');
    T.eq(tries.get(IMAGES[0]), 2, 'asked for again after the failure');
    T.ok(shown(c._items.get(0)), 'and shown the second time');
    T.eq(tries.get(IMAGES[1]), 2, 'a file that stays bad is retried once only');
    T.ok(!shown(c._items.get(1)) && c._items.get(1)._placeholder.visible, 'its placeholder stays');
    T.ok(warns.length >= 2 && warns.every(w => w.includes('Carousel thumbnail')), 'each failure logged once');
    cm.destroy();
});

T.runAsync('ThumbnailCache looks at a cache file on disk once per session (#8)', done => {
    const tdir = T.tmpDir('thumbs-known');
    const tc = new ThumbnailCache(tdir, appletDir + '/imagetool.py');
    const img = jpeg('known.jpg', 640, 360);
    let stats = 0;
    const real = tc._cacheFileValid.bind(tc);
    tc._cacheFileValid = p => { stats++; return real(p); };
    tc.ensureThumbnail(img, 250, 140, (err, path) => {
        T.ok(!err && GLib.file_test(path, GLib.FileTest.EXISTS), 'made');
        stats = 0;
        for (let i = 0; i < 3; i++) tc.ensureThumbnail(img, 250, 140, () => {});
        T.eq(stats, 0, 'a thumbnail made this session is not looked up again');
        const tc2 = new ThumbnailCache(tdir, appletDir + '/imagetool.py');
        let stats2 = 0;
        const real2 = tc2._cacheFileValid.bind(tc2);
        tc2._cacheFileValid = p => { stats2++; return real2(p); };
        for (let i = 0; i < 3; i++) tc2.ensureThumbnail(img, 250, 140, () => {});
        T.eq(stats2, 1, 'one already on disk: one look, then known');
        tc2.invalidate(path);
        T.ok(GLib.file_test(path, GLib.FileTest.EXISTS), 'invalidate() deletes nothing itself');
        tc2.ensureThumbnail(img, 250, 140, (err2, path2) => {
            T.ok(!err2 && path2 === path, 'after invalidate() it is made again');
            stats2 = 0;
            tc2.ensureThumbnail(img, 250, 140, () => {});
            T.eq([stats2, tc2._queue.length], [0, 0], 'and is known again once made');
            done();
        });
        T.eq(tc2._queue.length, 1, 'invalidate() forgot it: queued for making, though the file is still there');
    });
}, 20);

T.exit();
