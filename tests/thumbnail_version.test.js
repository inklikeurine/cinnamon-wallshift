// Thumbnails made before photos were turned upright (#7) may be sideways, so
// every cache name now carries a format version: old thumbnails are not used
// again but made anew, and the clean-up deletes the old files, also those of
// images still in use. The size suffixes stay as they were.
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
const GLib = imports.gi.GLib;
const require = T.makeRequire(ARGV[0]);
const ThumbnailCache = require('./modules/ThumbnailCache').ThumbnailCache;

const md5 = s => GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, s, -1);
const exists = p => GLib.file_test(p, GLib.FileTest.EXISTS);

T.run('cache names carry the thumbnail format version (#7)', () => {
    const tc = new ThumbnailCache(T.tmpDir('tv'), ARGV[0] + '/imagetool.py');
    const p = '/w/photo.jpg';
    const name = tc.getThumbnailPath(p, 250, 140).split('/').pop();
    T.ok(name !== md5(p) + '_l250.jpg', 'not the 0.2.3 name (the path alone, hashed)');
    T.ok(/^[0-9a-f]{32}_l250\.jpg$/.test(name), 'same shape and suffix: ' + name);
    T.ok(tc.getThumbnailPath(p, 250, 140) === tc.getThumbnailPath(p, 250, 140), 'stable');
    T.ok(tc.getThumbnailPath(p, 250, 140) !== tc.getThumbnailPath('/w/other.jpg', 250, 140), 'one per image');
});

T.runAsync('the clean-up deletes thumbnails of an older format, even of images in use (#7)', done => {
    const base = T.tmpDir('tv-prune');
    const tc = new ThumbnailCache(base, ARGV[0] + '/imagetool.py');
    const dir = base + '/thumbnails';
    const p = '/w/photo.jpg';
    GLib.mkdir_with_parents(dir, 0o755);
    const oldName = md5(p) + '_l250.jpg';
    const newPath = tc.getThumbnailPath(p, 250, 140);
    T.writeFile(dir + '/' + oldName, 'old');
    T.writeFile(newPath, 'new');
    tc.prune(new Set([p]), removed => {
        T.eq(removed, 1, 'one removed');
        T.ok(!exists(dir + '/' + oldName), 'the 0.2.3 thumbnail is gone');
        T.ok(exists(newPath), 'the current one is kept');
        done();
    });
}, 10);

T.exit();
