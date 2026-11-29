// Carousel thumbnails made ahead of time (0.3.0): ThumbnailCache.precache()
// makes only the missing ones (one listing of the folder, no check per image),
// on one worker at low priority, in small batches, and always lets a carousel
// request go first; a newer call replaces an older one; destroy() stops it.
// The applet asks for each monitor's images at that monitor's size, nearest the
// current image first, a minute after startup and a few seconds after changes.
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
const GLib = imports.gi.GLib;
const GdkPixbuf = imports.gi.GdkPixbuf;
const appletDir = ARGV[0];
imports.searchPath.unshift(ARGV[2] + '/support');
const L = imports.appletLoader;
const { WallshiftApplet, src, require } = L.load(T, appletDir);
const Utils = require('./modules/Utils');
const ThumbnailCache = require('./modules/ThumbnailCache').ThumbnailCache;
const tool = appletDir + '/imagetool.py';

function image(dir, name) {
    const pb = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 640, 360);
    pb.fill(0x557799ff);
    pb.savev(dir + '/' + name, 'jpeg', ['quality'], ['85']);
    return dir + '/' + name;
}
function wait(ms) {
    const loop = new GLib.MainLoop(null, false);
    GLib.timeout_add(GLib.PRIORITY_LOW, ms, () => { loop.quit(); return GLib.SOURCE_REMOVE; });
    loop.run();
}
function until(cond, ms) {
    const t0 = GLib.get_monotonic_time();
    while (!cond() && GLib.get_monotonic_time() - t0 < ms * 1000) wait(20);
    return cond();
}
// Every imagetool launch: its job count, whether it was a background run, and
// how many workers were running once it started (itself included).
const launches = [];
const realLines = Utils.spawnLines;
let cacheUnderTest = null;
Utils.spawnLines = function(argv, onLine, onExit) {
    if (argv[2] === 'thumbs')
        launches.push({ jobs: JSON.parse(argv[3]).length, background: argv[4] === '--background',
                        busy: cacheUnderTest ? cacheUnderTest._workers : -1 });
    return realLines(argv, onLine, onExit);
};

const dir = T.tmpDir('precache');
const imgs = [];
for (let i = 0; i < 20; i++) imgs.push(image(dir, 'p' + String(i).padStart(2, '0') + '.jpg'));

T.run('only missing thumbnails are made, by one low-priority worker in small batches (0.3.0)', () => {
    const tc = new ThumbnailCache(T.tmpDir('pc-a'), tool);
    cacheUnderTest = tc;
    let made = null;
    tc.ensureThumbnail(imgs[0], 250, 140, () => {});
    tc.ensureThumbnail(imgs[1], 250, 140, () => {});
    T.ok(until(() => tc._workers === 0 && tc._known.size === 2, 5000), 'two made the ordinary way');
    launches.length = 0;
    let stats = 0;
    const realValid = tc._cacheFileValid.bind(tc);
    tc._cacheFileValid = p => { stats++; return realValid(p); };
    tc.precache(imgs.map(p => ({ imagePath: p, w: 250, h: 140 })).concat([{ imagePath: imgs[3], w: 250, h: 140 }]),
                n => { made = n; });
    T.ok(until(() => made !== null, 20000), 'finished');
    T.eq(made, 18, 'the 18 missing ones made; the 2 there and a repeat skipped');
    T.eq(stats, 0, 'what is there was read from one folder listing, not checked one by one');
    T.ok(launches.length > 0 && launches.every(l => l.background), 'every launch a background one (--background)');
    T.ok(launches.every(l => l.jobs <= 8), 'small batches: ' + launches.map(l => l.jobs).join(','));
    T.ok(launches.every(l => l.busy === 1), 'one worker at a time');
    T.ok(imgs.every(p => GLib.file_test(tc.getThumbnailPath(p, 250, 140), GLib.FileTest.EXISTS)), 'all on disk');
    T.eq(tc._known.size, 20, 'and all known: no stat when the carousel asks');
    let sync = false;
    tc.ensureThumbnail(imgs[10], 250, 140, () => { sync = true; });
    T.ok(sync, 'the carousel gets a pre-made one at once');
    tc.destroy();
});

T.run('a carousel request goes first, on the other worker (0.3.0)', () => {
    const tc = new ThumbnailCache(T.tmpDir('pc-b'), tool);
    cacheUnderTest = tc;
    const extra = image(dir, 'wanted-now.jpg');
    let made = null, got = null, bgLeft = -1;
    tc.precache(imgs.map(p => ({ imagePath: p, w: 180, h: 100 })), n => { made = n; });
    T.ok(until(() => tc._bgWorkers === 1, 5000), 'background running');
    launches.length = 0;
    tc.ensureThumbnail(extra, 180, 100, (err, path) => { got = path; bgLeft = tc._background.length; });
    T.ok(until(() => got !== null, 5000), 'the carousel request is answered');
    T.ok(launches[0] && !launches[0].background && launches[0].busy === 2, 'started at once beside the background worker');
    T.ok(bgLeft > 0, 'before the background work was done (' + bgLeft + ' jobs still waiting)');
    T.ok(until(() => made !== null, 20000), 'background finishes after');
    T.eq(made, 20);
    tc.destroy();
});

T.run('a newer precache() replaces the older; destroy() stops it (0.3.0)', () => {
    const tc = new ThumbnailCache(T.tmpDir('pc-c'), tool);
    cacheUnderTest = tc;
    let first = null, second = null;
    tc.precache(imgs.map(p => ({ imagePath: p, w: 320, h: 180 })), n => { first = n; });
    tc.precache(imgs.slice(0, 3).map(p => ({ imagePath: p, w: 320, h: 180 })), n => { second = n; });
    T.ok(until(() => second !== null, 10000), 'the newer one finishes');
    T.eq([first, second], [null, 3], 'only the newer list was made; the older never reports');
    launches.length = 0;
    let done = false;
    tc.precache(imgs.map(p => ({ imagePath: p, w: 140, h: 250 })), () => { done = true; });
    until(() => tc._bgWorkers === 1, 5000);
    tc.destroy();
    wait(1500);
    T.eq([done, tc._background.length], [false, 0], 'destroyed: no report, nothing left queued');
    T.ok(launches.length <= 1, 'no new worker after destroy()');
});

// ── The applet ─────────────────────────────────────────────────────────────────

function fakeApplet() {
    const a = Object.create(WallshiftApplet.prototype);
    a._destroyed = false;
    a._precacheTimerId = 0;
    a._precacheStarted = false;
    a._carouselThumbSize = 'medium';
    a._syncPool = null;
    const sorted = ['/w/a.jpg', '/w/b.jpg', '/w/c.jpg', '/w/d.jpg', '/w/e.jpg'];
    a._imagePools = new Map([['DP-1', { getImages: () => sorted.slice() }], ['HDMI-1', { getImages: () => ['/v/x.jpg', '/v/y.jpg'] }]]);
    a._monitorManager = { getMonitors: () => [{ name: 'DP-1', width: 1920, height: 1080 }, { name: 'HDMI-1', width: 1080, height: 1920 }] };
    const cur = { 'DP-1': '/w/c.jpg', 'HDMI-1': '/v/y.jpg' };
    a._stateManager = { getMonitorRecord: n => ({ currentImage: cur[n] }), saveSync() {} };
    a.asked = null;
    a._thumbnailCache = { precache: jobs => { a.asked = jobs; }, destroy() {} };
    return a;
}

T.run('each monitor\'s images at its size, nearest the current image first, monitors in turn (0.3.0)', () => {
    const a = fakeApplet();
    const jobs = a._precacheJobs();
    // the whole list: the one test of the order thumbnails are made in
    T.eq(jobs.map(j => j.imagePath), ['/w/c.jpg', '/v/y.jpg', '/w/d.jpg', '/v/x.jpg', '/w/b.jpg', '/w/e.jpg', '/w/a.jpg']);
    T.eq([jobs[0].w, jobs[0].h], [250, 140], 'landscape monitor: landscape size');
    T.eq([jobs[1].w, jobs[1].h], [140, 250], 'portrait monitor: turned size');
    a._carouselThumbSize = 'large';
    T.eq([a._precacheJobs()[0].w, a._precacheJobs()[0].h], [320, 180], 'follows the thumbnail size setting');
});

T.run('first run a minute after startup; later ones a few seconds after a change (0.3.0)', () => {
    const a = fakeApplet();
    a._schedulePrecache();
    const first = a._precacheTimerId;
    T.ok(first > 0, 'armed');
    a._schedulePrecache();
    T.eq(a._precacheTimerId, first, 'a change before the first run keeps the first run\'s minute');
    a._runPrecache();
    T.ok(a.asked && a.asked.length === 7 && a._precacheStarted, 'ran');
    a._schedulePrecache();
    const later = a._precacheTimerId;
    a._schedulePrecache();
    T.ok(later > 0 && a._precacheTimerId !== later, 'after that: re-armed on each change (settles first)');
    a._monitorManager.destroy = () => {};
    a.on_applet_removed_from_panel(false);
    T.eq(a._precacheTimerId, 0, 'removed with the applet');
    const d = /PRECACHE_FIRST_DELAY_SECONDS = (\d+)/.exec(src), e = /PRECACHE_DELAY_SECONDS += (\d+)/.exec(src);
    T.eq([Number(d[1]), Number(e[1])], [60, 5]);
});

T.run('it is asked for after pool setup, new images and a size change (0.3.0)', () => {
    const setup = src.slice(src.indexOf('    _setupImagePools(onDone) {'), src.indexOf('    _poolFolders() {'));
    T.ok(setup.includes('this._schedulePrecache()'), 'after every pool setup');
    const changed = src.slice(src.indexOf('    _onFolderChanged(root) {'), src.indexOf('    _getTotalImageCount() {'));
    T.ok(changed.includes('this._schedulePrecache()'), 'after images came or went');
    const bind = src.slice(src.indexOf('        let carousel = () => {'), src.indexOf("this._settings.bind('carousel-edge'"));
    T.ok(bind.includes('this._schedulePrecache()'), 'after a carousel setting changes (the thumbnail size)');
});

Utils.spawnLines = realLines;
T.exit();
