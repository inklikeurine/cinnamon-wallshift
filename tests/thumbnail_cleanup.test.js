// Old thumbnails cleaned up (#6), and the thumbnail cache moved to ~/.cache
// (it was in ~/.local/share/wallshift, where data that cannot be made again
// lives). ThumbnailCache.prune() deletes, in the background, the thumbnails of
// images no pool holds any more and leftover .part files, never files it did
// not write; moveOldCache() carries the old folder over with one rename. The
// applet runs the clean-up once a session, and not while a chosen folder is
// missing.
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
const GLib = imports.gi.GLib;
const appletDir = ARGV[0];
imports.searchPath.unshift(ARGV[2] + '/support');
const L = imports.appletLoader;
const { WallshiftApplet, src, require } = L.load(T, appletDir);
const TCM = require('./modules/ThumbnailCache');
const ThumbnailCache = TCM.ThumbnailCache;
const tool = appletDir + '/imagetool.py';

const md5 = p => GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, p, -1);
const exists = p => GLib.file_test(p, GLib.FileTest.EXISTS);
function fill(dir, names) { GLib.mkdir_with_parents(dir, 0o755); for (const n of names) T.writeFile(dir + '/' + n, 'x'.repeat(10)); }

T.runAsync('prune: thumbnails of images no pool holds are deleted, in the background (#6)', done => {
    const base = T.tmpDir('prune');
    const tc = new ThumbnailCache(base, tool);
    const dir = base + '/thumbnails';
    const name = (p, w, h) => tc.getThumbnailPath(p, w, h).split('/').pop();   // the cache's own names
    const A = '/w/kept.jpg', B = '/w/gone.jpg';
    fill(dir, [name(A, 250, 140), name(A, 180, 100), name(A, 140, 250) + '.part',
               name(B, 250, 140), name(B, 320, 180), 'notes.txt', md5(B) + '.png']);
    const many = [];
    for (let i = 0; i < 450; i++) many.push(name('/old/' + i + '.jpg', 250, 140));   // more than one listing batch
    fill(dir, many);
    tc._known.add(dir + '/' + name(B, 250, 140));
    tc.prune(new Set([A]), (removed, bytes) => {
        T.eq(removed, 3 + many.length, 'two of the gone image, a leftover .part, and all 450 old ones');
        T.eq(bytes, removed * 10, 'their size is reported');
        T.ok(exists(dir + '/' + name(A, 250, 140)) && exists(dir + '/' + name(A, 180, 100)),
             'every size of a held image kept');
        T.ok(!exists(dir + '/' + name(B, 250, 140)) && !exists(dir + '/' + name(A, 140, 250) + '.part'), 'gone image and .part deleted');
        T.ok(many.every(n => !exists(dir + '/' + n)), 'old ones deleted');
        T.ok(exists(dir + '/notes.txt') && exists(dir + '/' + md5(B) + '.png'), 'files it did not write are left alone');
        T.ok(!tc._known.has(dir + '/' + name(B, 250, 140)), 'a deleted thumbnail is no longer "known"');
        T.eq(tc._cleaning, null, 'finished');
        done();
    });
    T.ok(exists(dir + '/' + name(B, 250, 140)), 'nothing deleted before the main loop runs');
    T.ok(tc._cleaning !== null, 'clean-up in progress');
    let second = false;
    tc.prune(new Set(), () => { second = true; });
    T.eq(second, false, 'a second prune while one runs is ignored (it would see half a folder)');
}, 30);

T.runAsync('prune stops, silently, when the cache is destroyed (#6)', done => {
    const base = T.tmpDir('prune-stop');
    const tc = new ThumbnailCache(base, tool);
    const names = [];
    for (let i = 0; i < 300; i++) names.push(md5('/x/' + i) + '_l250.jpg');
    fill(base + '/thumbnails', names);
    let called = false;
    tc.prune(new Set(), () => { called = true; });
    tc.destroy();
    T.eq(tc._cleaning, null, 'destroy() cancels it');
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
        T.eq(called, false, 'no callback after destroy()');
        T.ok(names.some(n => exists(base + '/thumbnails/' + n)), 'stopped before deleting everything');
        done();
        return GLib.SOURCE_REMOVE;
    });
}, 10);

T.runAsync('moveOldCache: one rename to ~/.cache, or the old copy deleted (0.3.0)', done => {
    const root = T.tmpDir('move');
    T.eq(TCM.moveOldCache(root + '/nothing', root + '/cache/wallshift/thumbnails'), 'none', 'no old folder: nothing to do');
    const name = md5('/w/a.jpg') + '_l250.jpg';
    fill(root + '/share/thumbnails', [name]);
    T.eq(TCM.moveOldCache(root + '/share/thumbnails', root + '/cache/wallshift/thumbnails'), 'moved');
    T.ok(exists(root + '/cache/wallshift/thumbnails/' + name) && !exists(root + '/share/thumbnails'),
         'moved with its thumbnails, old folder gone');
    // Both there (a downgrade and upgrade, say): the old one is emptied and removed.
    fill(root + '/share/thumbnails', [md5('/w/b.jpg') + '_l250.jpg']);
    T.eq(TCM.moveOldCache(root + '/share/thumbnails', root + '/cache/wallshift/thumbnails'), 'removing');
    T.ok(exists(root + '/cache/wallshift/thumbnails/' + name), 'the new folder is untouched');
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
        T.ok(!exists(root + '/share/thumbnails'), 'old folder deleted in the background');
        done();
        return GLib.SOURCE_REMOVE;
    });
}, 10);

T.run('the applet keeps thumbnails in the user cache folder (0.3.0)', () => {
    T.ok(/this\._thumbBase = GLib\.get_user_cache_dir\(\) \+ '\/wallshift'/.test(src), 'base is ~/.cache/wallshift');
    T.ok(/new ThumbnailCache\(this\._thumbBase,/.test(src), 'the cache is made there');
    T.ok(/moveOldCache\(this\._stateDir \+ '\/thumbnails'/.test(src), 'the old folder is carried over');
});

// ── The applet's once-a-session clean-up ───────────────────────────────────────

function fakeApplet(o) {
    const a = Object.create(WallshiftApplet.prototype);
    a._destroyed = false;
    a._pruned = false;
    a._pruneTimerId = 0;
    a._syncMode = !!o.sync;
    a._globalFolder = o.globalFolder;
    a._monitorConfig = { monitors: o.monitors || {} };
    a._monitorManager = { getMonitors: () => [{ name: 'DP-1' }, { name: 'HDMI-1' }] };
    a._imagePools = new Map([['DP-1', { getImages: () => ['/w/1.jpg', '/w/2.jpg'] }],
                             ['HDMI-1', { getImages: () => ['/w/2.jpg', '/v/3.jpg'] }]]);
    a._syncPool = o.sync ? { getImages: () => ['/w/1.jpg'] } : null;
    a.pruned = null;
    a._thumbnailCache = { prune: (set, cb) => { a.pruned = [...set].sort(); a.cb = cb; }, destroy() {} };
    a._monitorManager.destroy = () => {};
    return a;
}

T.run('once a session, the pools\' images are what is kept (#6)', () => {
    const here = T.tmpDir('folders');
    const a = fakeApplet({ globalFolder: here });
    a._pruneThumbnails();
    T.eq(a.pruned, ['/v/3.jpg', '/w/1.jpg', '/w/2.jpg'], 'every monitor\'s images, once each');
    a.pruned = null;
    a._pruneThumbnails();
    T.eq(a.pruned, null, 'not twice in a session');
    const s = fakeApplet({ globalFolder: here, sync: true });
    s._pruneThumbnails();
    T.eq(s.pruned, ['/w/1.jpg'], 'Sync mode: the one pool');
});

T.run('no clean-up while a chosen folder is missing, or over an empty scan (#6)', () => {
    const here = T.tmpDir('folders2');
    const a = fakeApplet({ globalFolder: here + '/unplugged-drive' });
    a._pruneThumbnails();
    T.eq([a.pruned, a._pruned], [null, false], 'wallpaper folder missing: skipped, tried again next session');
    const b = fakeApplet({ globalFolder: here, monitors: { 'HDMI-1': { folder: here + '/gone' } } });
    b._pruneThumbnails();
    T.eq(b.pruned, null, 'a monitor\'s own folder missing: skipped');
    const c = fakeApplet({ globalFolder: here, monitors: { 'HDMI-1': { folder: here + '/gone', enabled: false } } });
    c._pruneThumbnails();
    T.ok(c.pruned !== null, 'a switched-off monitor\'s folder does not count');
    const d = fakeApplet({ globalFolder: here });
    d._imagePools = new Map([['DP-1', { getImages: () => [] }]]);
    d._pruneThumbnails();
    T.eq(d.pruned, null, 'nothing scanned: the cache is never wiped');
});

T.run('the clean-up waits after startup, is armed once, and is cancelled on removal (#6)', () => {
    const a = fakeApplet({});
    a._schedulePrune();
    const id = a._pruneTimerId;
    T.ok(id > 0, 'timer armed');
    a._schedulePrune();
    T.eq(a._pruneTimerId, id, 'not armed twice');
    a.on_applet_removed_from_panel(false);
    T.eq(a._pruneTimerId, 0, 'removed with the applet');
    T.ok(/PRUNE_DELAY_SECONDS = (\d+)/.exec(src)[1] >= 60, 'a minute or more after startup');
});

T.exit();
