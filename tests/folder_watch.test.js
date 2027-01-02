// New images picked up without a rescan (#5). FolderWatcher watches every
// folder of a wallpaper tree (not hidden ones, as find skips them), reports a
// change once things settle, watches folders that appear, and a tree with more
// folders than the limit is polled instead, logged once. ImagePool.reconcile()
// takes in what a fresh scan found without restarting the no-repeat cycle. The
// applet rescans only the folder that changed and leaves the wallpaper alone.
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
const GLib = imports.gi.GLib;
const appletDir = ARGV[0];
imports.searchPath.unshift(ARGV[2] + '/support');
const L = imports.appletLoader;
const S = imports.fakeShell;
const { WallshiftApplet, require } = L.load(T, appletDir);
const FolderWatcher = require('./modules/FolderWatcher').FolderWatcher;
const ImagePoolModule = require('./modules/ImagePool');
const ImagePool = ImagePoolModule.ImagePool;

const mkdir = p => GLib.mkdir_with_parents(p, 0o755);
function wait(ms) {
    const loop = new GLib.MainLoop(null, false);
    GLib.timeout_add(GLib.PRIORITY_LOW, ms, () => { loop.quit(); return GLib.SOURCE_REMOVE; });
    loop.run();
}
// Run the main loop until cond() or the timeout; returns cond().
function until(cond, ms) {
    const t0 = GLib.get_monotonic_time();
    while (!cond() && GLib.get_monotonic_time() - t0 < ms * 1000) wait(20);
    return cond();
}
function warnings(fn) {
    const out = [], real = global.logWarning;
    global.logWarning = m => out.push(m);
    try { fn(); } finally { global.logWarning = real; }
    return out;
}

T.run('changes anywhere in the tree are reported once they settle; noise is not (#5)', () => {
    const root = T.tmpDir('watch');
    mkdir(root + '/a/b'); mkdir(root + '/.hidden');
    const seen = [];
    const w = new FolderWatcher(r => seen.push(r), { settleMs: 150 });
    w.setFolders([root]);
    T.ok(until(() => w.watchedCount === 3, 2000), 'root, a and a/b watched; .hidden not (' + w.watchedCount + ')');

    T.writeFile(root + '/a/b/new.jpg', 'x');
    T.writeFile(root + '/a/b/two.png', 'x');
    T.ok(until(() => seen.length > 0, 2000), 'an image added two folders down is noticed');
    wait(300);
    T.eq(seen, [root], 'two images at once: one report, for the root');

    seen.length = 0;
    T.writeFile(root + '/notes.txt', 'x');
    T.writeFile(root + '/.hidden/secret.jpg', 'x');
    T.writeFile(root + '/.tmp.jpg', 'x');
    wait(500);
    T.eq(seen, [], 'not an image, in a hidden folder, or hidden itself: nothing');

    GLib.unlink(root + '/a/b/new.jpg');
    T.ok(until(() => seen.length === 1, 2000), 'a removed image is noticed');

    seen.length = 0;
    mkdir(root + '/c');
    T.ok(until(() => seen.length === 1, 2000), 'a new folder is noticed');
    T.ok(until(() => w.watchedCount === 4, 2000), 'and watched');
    seen.length = 0;
    T.writeFile(root + '/c/in-new-folder.webp', 'x');
    T.ok(until(() => seen.length === 1, 2000), 'an image put in the new folder is noticed');

    seen.length = 0;
    GLib.rename(root + '/a/b/two.png', root + '/a/b/renamed.png');
    T.ok(until(() => seen.length === 1, 2000), 'a renamed image is noticed');
    w.destroy();
});

T.run('more folders than the limit: polled instead, logged once, nothing watched (#5)', () => {
    const root = T.tmpDir('watch-big');
    for (let i = 0; i < 6; i++) mkdir(root + '/d' + i);
    const seen = [];
    let w;
    const warns = warnings(() => {
        w = new FolderWatcher(r => seen.push(r), { limit: 4, pollSeconds: 1 });
        w.setFolders([root]);
        until(() => seen.length >= 1, 3000);
        w.setFolders([]);
        w.setFolders([root]);         // the same tree again: no second warning
        wait(200);
    });
    T.eq(w.watchedCount, 0, 'no folder watched');
    T.ok(seen.length >= 1 && seen.every(r => r === root), 'rescanned on a timer');
    T.eq(warns.length, 1, 'one warning: ' + warns[0]);
    T.ok(/more than 4 folders/.test(warns[0] || ''), 'it says why');
    w.destroy();
});

T.run('the limit counts every tree; folders that go are released (#5)', () => {
    const one = T.tmpDir('watch-1'), two = T.tmpDir('watch-2');
    mkdir(one + '/x'); mkdir(two + '/y'); mkdir(two + '/z');
    let w;
    warnings(() => {
        w = new FolderWatcher(() => {}, { limit: 4, pollSeconds: 3600 });
        w.setFolders([one, two]);
        until(() => w.watchedCount >= 2, 1500);
        wait(300);
    });
    T.eq(w.watchedCount, 2, 'the first tree fits (2), the second (3) would go over 4: polled');
    w.setFolders([two]);
    T.ok(until(() => w.watchedCount === 3, 1500), 'the first tree dropped: the second now fits');
    w.setFolders([]);
    T.eq(w.watchedCount, 0, 'no folders: nothing watched');
    w.destroy();
});

T.run('destroy() leaves no monitor, timer or callback behind (#5)', () => {
    const root = T.tmpDir('watch-destroy');
    mkdir(root + '/a');
    const src = S.trackSources(GLib);
    try {
        let calls = 0;
        const w = new FolderWatcher(() => calls++, { settleMs: 100 });
        w.setFolders([root]);
        until(() => w.watchedCount === 2, 1500);
        T.writeFile(root + '/a/x.jpg', 'x');
        wait(50);                     // event in, settle timer armed
        w.destroy();
        wait(300);
        T.eq(calls, 0, 'no report after destroy()');
        T.eq(w.watchedCount, 0, 'monitors released');
        T.eq(src.pending.size, 0, 'no timer left');
        w.setFolders([root]);
        T.eq(w.watchedCount, 0, 'a destroyed watcher watches nothing');
    } finally {
        src.restore();
    }
});

// ── ImagePool.reconcile ────────────────────────────────────────────────────────

T.run('reconcile: new images join the cycle under way, gone ones leave (#5)', () => {
    const pool = new ImagePool('t');
    const all = [];
    for (let i = 0; i < 10; i++) all.push('/w/' + i + '.jpg');
    pool._allImages = all.slice();
    pool._queue = all.slice();
    const shown = [];
    for (let i = 0; i < 6; i++) shown.push(pool.next());
    const left = pool._queue.slice();
    pool.setTrashedPaths(['/w/trashed.jpg']);
    const now = all.filter(p => p !== left[0] && p !== shown[0]).concat(['/w/new.jpg', '/w/trashed.jpg']);
    T.eq(pool.reconcile(now), { added: 1, removed: 2 });
    T.eq(pool.getCount(), 9, '10 − 2 + 1; the trashed image stays out');
    T.ok(pool._queue.includes('/w/new.jpg'), 'the new image is still to come in this cycle');
    T.eq(pool._queue.filter(p => p !== '/w/new.jpg'), left.slice(1), 'the rest of the cycle is unchanged, in order');
    const next = [];
    for (let i = 0; i < 4; i++) next.push(pool.next());
    T.ok(next.every(p => !shown.includes(p)), 'nothing shown this cycle comes back before it ends');
    T.eq(pool.reconcile(now), { added: 0, removed: 0 }, 'the same scan again: no change');
});

T.run('reconcile, A–Z order: the list stays sorted (#5)', () => {
    const pool = new ImagePool('t');
    pool.setOrder('sequential');
    pool._allImages = ['/w/a.jpg', '/w/c.jpg'];
    pool.reconcile(['/w/a.jpg', '/w/b.jpg', '/w/c.jpg']);
    T.eq(pool._allImages, ['/w/a.jpg', '/w/b.jpg', '/w/c.jpg']);
});

// ── The applet ─────────────────────────────────────────────────────────────────

function fakeApplet() {
    const a = Object.create(WallshiftApplet.prototype);
    a._destroyed = false;
    a._poolGen = 1;
    const mk = (folder, imgs) => {
        const p = new ImagePool(folder);
        p._folders = [folder];
        p._allImages = imgs.slice();
        p._queue = imgs.slice();
        return p;
    };
    a._imagePools = new Map([['DP-1', mk('/w', ['/w/1.jpg'])], ['HDMI-1', mk('/w', ['/w/1.jpg'])],
                             ['DP-2', mk('/v', ['/v/9.jpg'])]]);
    a._syncPool = null;
    a.tooltips = 0;
    a._updateTooltip = () => a.tooltips++;
    a.carousel = 0;
    a._carouselManager = { updatePools: () => a.carousel++ };
    a.composed = 0;
    a._applyImages = () => a.composed++;
    a._changeWallpaper = () => a.composed++;
    return a;
}

T.run('a change rescans that folder only, updates its pools, keeps the wallpaper (#5)', () => {
    const real = ImagePoolModule.findImages;
    const scans = [];
    let answer = null;
    ImagePoolModule.findImages = (folder, cb) => { scans.push(folder); answer = cb; };
    try {
        const a = fakeApplet();
        T.eq(a._poolFolders().sort(), ['/v', '/w'], 'the watcher is given each pool folder once');
        a._onFolderChanged('/w');
        T.eq(scans, ['/w'], 'one scan, of the folder that changed');
        answer(['/w/1.jpg', '/w/2.jpg']);
        T.eq([a._imagePools.get('DP-1').getCount(), a._imagePools.get('HDMI-1').getCount(), a._imagePools.get('DP-2').getCount()],
             [2, 2, 1], 'both monitors on /w got the new image; /v untouched');
        T.eq([a.tooltips, a.carousel, a.composed], [1, 1, 0], 'tooltip and carousel refreshed, no new wallpaper');
        a._onFolderChanged('/w');
        answer(['/w/1.jpg', '/w/2.jpg']);
        T.eq([a.tooltips, a.carousel], [1, 1], 'nothing new: nothing refreshed');
        a._onFolderChanged('/w');
        a._poolGen++;                 // pools rebuilt while the scan ran
        answer(['/w/1.jpg']);
        T.eq(a._imagePools.get('DP-1').getCount(), 2, 'a stale scan is dropped');
        scans.length = 0;
        a._onFolderChanged('/elsewhere');
        T.eq(scans, [], 'a folder no pool uses: no scan');
    } finally {
        ImagePoolModule.findImages = real;
    }
});

T.run('the watcher follows the pools and goes with the applet (#5)', () => {
    const src = T.readFile(appletDir + '/applet.js');
    T.ok(/this\._folderWatcher\.setFolders\(this\._poolFolders\(\)\)/.test(src), 'given the pool folders after every pool setup');
    const removal = src.slice(src.indexOf('    on_applet_removed_from_panel('));
    T.ok(removal.includes('this._folderWatcher.destroy()'), 'destroyed on removal');
});

T.exit();
