// OldPictures.js — Deletes the combined pictures older versions left behind (#43).
//
// Up to 0.4.0, on Cinnamon 6.6, Wallshift built one picture across all monitors
// and kept it in ~/.local/share/wallshift/cache/. Nothing makes or reads those
// files now. This is temporary code: it can go in a later version.
//
// These are the user's files, so the rule is caution: only the names below,
// only regular files directly in that folder, and none that anything still
// points at. If that can't be told for sure, nothing is deleted; the next start
// looks again. Files are compared as files (device and inode), not as text, so
// an encoded address or a symlink on the way makes no difference.

const Gio  = imports.gi.Gio;
const GLib = imports.gi.GLib;

const Extension = imports.ui.extension;
const Me = Extension.getCurrentExtension();
const Utils = Me.imports.modules.Utils;

// Every name Wallshift gave a combined picture, and imagetool.py's temporary
// copy of the two it wrote itself.
const NAMES = ['current_wallpaper_0.jpg', 'current_wallpaper_1.jpg',
               'current_wallpaper_0.jpg.part', 'current_wallpaper_1.jpg.part',
               'current_wallpaper.jpg', 'current_wallpaper.png'];

const ATTRIBUTES = 'standard::name,standard::type,standard::size,unix::device,unix::inode';

var isOldName = function(name) {
    return NAMES.includes(name) || (name.startsWith('compositing_') && name.endsWith('.jpg'));
};

// What Cinnamon's settings name as a picture or a slideshow's source, including
// the entries of monitors that are not connected right now. picture-uri counts
// only while the list is empty: that is the one time Cinnamon falls back to it,
// and 0.4.0's last combined picture stays named there for good. Throws if the
// settings can't be read.
var storedReferences = function() {
    let source = Gio.SettingsSchemaSource.get_default();
    let schema = source && source.lookup('org.cinnamon.desktop.background', true);
    if (!schema || !schema.has_key('picture-uri-list'))
        throw new Error('the wallpaper settings are not there');
    let settings = new Gio.Settings({ settings_schema: schema });
    let entries = settings.get_value('picture-uri-list').recursiveUnpack();
    if (!entries.length) return [settings.get_string('picture-uri')];
    let refs = [];
    for (let entry of entries) refs.push(entry['picture-uri'], entry['slideshow-source']);
    return refs;
};

// The paths a reference may stand for: a path, a file:// address, or a
// slideshow source ("directory://…").
function pathsOf(ref) {
    if (typeof ref !== 'string' || !ref) return [];
    if (ref.startsWith('/')) return [ref];
    let match = ref.match(/^([a-z]+):\/\/(.*)$/i);
    if (!match) return [];
    let paths = [match[2]];
    try { paths.push(decodeURIComponent(match[2])); } catch (e) { /* a bare % */ }
    if (match[1].toLowerCase() === 'file') paths.push(Gio.File.new_for_uri(ref).get_path());
    return paths.filter(p => p && p.startsWith('/'));
}

function identity(info) {
    return info.get_attribute_as_string('unix::device') + ':' + info.get_attribute_as_string('unix::inode');
}

function missing(e) {
    return e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) ||
           e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_DIRECTORY);
}

// Promise wrappers around Gio's async calls.
function call(start, finish) {
    return new Promise((resolve, reject) => {
        start((object, res) => {
            try { resolve(finish(object, res)); }
            catch (e) { reject(e); }
        });
    });
}

function queryInfo(file, flags, cancellable) {
    return call(cb => file.query_info_async(ATTRIBUTES, flags, GLib.PRIORITY_LOW, cancellable, cb),
                (f, res) => f.query_info_finish(res));
}

function remove(file, cancellable) {
    return call(cb => file.delete_async(GLib.PRIORITY_LOW, cancellable, cb),
                (f, res) => f.delete_finish(res));
}

// The old pictures in `folder`: regular files only, symlinks not followed.
async function candidates(folder, cancellable) {
    let list = await call(cb => folder.enumerate_children_async(ATTRIBUTES,
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_LOW, cancellable, cb),
        (f, res) => f.enumerate_children_finish(res));
    let found = [];
    for (;;) {
        let infos = await call(cb => list.next_files_async(100, GLib.PRIORITY_LOW, cancellable, cb),
                               (l, res) => l.next_files_finish(res));
        if (!infos.length) break;
        for (let info of infos)
            if (info.get_file_type() === Gio.FileType.REGULAR && isOldName(info.get_name()))
                found.push({ file: folder.get_child(info.get_name()), id: identity(info), size: info.get_size() });
    }
    list.close(null);
    return found;
}

async function run(dir, references, cancellable) {
    let result = { removed: 0, bytes: 0, kept: 0, failed: 0 };
    let folder = Gio.File.new_for_path(dir);
    let info;
    try {
        info = await queryInfo(folder, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, cancellable);
    } catch (e) {
        if (missing(e)) return result;           // nothing left to do, ever
        throw e;
    }
    if (info.get_file_type() !== Gio.FileType.DIRECTORY) return result;

    let old = await candidates(folder, cancellable);
    if (old.length) {
        let refs = references();
        if (!refs) throw new Error('Cinnamon\'s wallpaper list is not loaded');
        // Is the folder itself named (a slideshow's source, say), or a file?
        let used = new Set();
        for (let path of new Set([].concat(...refs.map(pathsOf)))) {
            try {
                used.add(identity(await queryInfo(Gio.File.new_for_path(path),
                    Gio.FileQueryInfoFlags.NONE, cancellable)));
            } catch (e) {
                if (!missing(e)) throw e;        // can't tell what it points at
            }
        }
        let all = used.has(identity(info));
        for (let picture of old) {
            if (cancellable.is_cancelled()) return result;
            if (all || used.has(picture.id)) { result.kept++; continue; }
            try {
                await remove(picture.file, cancellable);
                result.removed++;
                result.bytes += picture.size;
            } catch (e) {
                result.failed++;
            }
        }
    }
    try {
        await remove(folder, cancellable);       // a plain rmdir: only if empty
    } catch (e) { /* not empty */ }
    return result;
}

// Delete the old pictures in `dir` that nothing points at, then the folder if
// that leaves it empty.
//   references: function() → every path or address that names a picture or
//               folder in use, or null when that can't be told (it may throw)
//   cancellable: cancel it when the applet goes
//   done(result): optional; { removed, bytes, kept, failed }, or null when
//               nothing was done for certain
var cleanUp = function(dir, references, cancellable, done) {
    run(dir, references, cancellable).then(result => {
        if (cancellable.is_cancelled()) return;
        if (result.removed || result.kept || result.failed)
            Utils.log('Old combined pictures: removed ' + result.removed + ' (' +
                (result.bytes / 1048576).toFixed(1) + ' MB)' +
                (result.kept ? ', kept ' + result.kept + ' still in use' : '') +
                (result.failed ? ', could not remove ' + result.failed : ''));
        if (done) done(result);
    }).catch(e => {
        if (cancellable.is_cancelled()) return;
        Utils.warn('Old combined pictures left for the next start: ' + e.message);
        if (done) done(null);
    });
};
