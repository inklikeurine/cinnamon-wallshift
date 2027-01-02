// FolderWatcher.js — Notices images added to or removed from the wallpaper
// folders (#5), so they join or leave the rotation without a rescan.
//
// Each folder is scanned with all its subfolders, but a Gio file monitor sees one
// folder only, so every folder in the tree gets its own monitor: hidden folders
// and symbolic links are skipped, as the image scan (find) skips them. At most
// WATCH_LIMIT folders are watched in all. A tree that would go over the limit is
// not watched; it is rescanned every POLL_MINUTES instead, and that is logged
// once. A change is reported SETTLE_MS after the last event in its folder tree,
// so copying a hundred images in is one rescan, not a hundred.
//
//   let w = new FolderWatcher(root => …rescan root…);
//   w.setFolders(['/home/me/Pictures/Wallpapers', …]);   // whenever they change
//   w.destroy();                                         // releases everything

const GLib = imports.gi.GLib;
const Gio  = imports.gi.Gio;

const Extension = imports.ui.extension;
const Me = Extension.getCurrentExtension();
const Utils = Me.imports.modules.Utils;

var WATCH_LIMIT  = 200;
var SETTLE_MS    = 3000;
var POLL_MINUTES = 30;

const EV = Gio.FileMonitorEvent;
const LIST_BATCH = 100;   // directory entries read per step while walking a tree

var FolderWatcher = class FolderWatcher {

    // onChange(root): something in root's tree changed; rescan it.
    // opts (tests): { limit, settleMs, pollSeconds }
    constructor(onChange, opts) {
        let o = opts || {};
        this._onChange   = onChange;
        this._limit      = o.limit || WATCH_LIMIT;
        this._settleMs   = o.settleMs || SETTLE_MS;
        this._pollSecs   = o.pollSeconds || POLL_MINUTES * 60;
        this._roots      = new Map();   // root → Root
        this._warned     = new Set();   // roots already logged as too big
        this._destroyed  = false;
    }

    // The folders to watch (roots of trees). Unchanged ones keep their monitors.
    setFolders(folders) {
        if (this._destroyed) return;
        let wanted = new Set((folders || []).filter(f => f && Utils.dirExists(f)));
        let freed = false;
        for (let [root, r] of this._roots)
            if (!wanted.has(root)) { this._release(r); this._roots.delete(root); freed = true; }
        // Room was freed: trees that were too big get another try.
        if (freed)
            for (let r of this._roots.values())
                if (r.tooBig) { GLib.source_remove(r.pollId); r.pollId = 0; r.tooBig = false; this._walk(r); }
        for (let root of wanted)
            if (!this._roots.has(root)) this._watch(root);
        this._commit();
    }

    // Folders watched now, in all trees.
    get watchedCount() {
        let n = 0;
        for (let r of this._roots.values()) n += r.monitors.size;
        return n;
    }

    destroy() {
        this._destroyed = true;
        for (let r of this._roots.values()) this._release(r);
        this._roots.clear();
        this._onChange = null;
    }

    // ── Internal ───────────────────────────────────────────────────────────────

    _watch(root) {
        let r = { root, monitors: new Map(), cancellable: new Gio.Cancellable(),
                  settleId: 0, pollId: 0, rewalk: false, walking: false, walked: null, tooBig: false };
        this._roots.set(root, r);
        this._walk(r);
    }

    // Stop everything for one tree.
    _release(r) {
        r.cancellable.cancel();
        for (let [mon, id] of r.monitors.values()) { mon.disconnect(id); mon.cancel(); }
        r.monitors.clear();
        if (r.settleId) { GLib.source_remove(r.settleId); r.settleId = 0; }
        if (r.pollId)   { GLib.source_remove(r.pollId); r.pollId = 0; }
    }

    // Room left under the limit for tree r (its own monitors don't count against it).
    _budget(r) {
        let used = 0;
        for (let other of this._roots.values()) if (other !== r) used += other.monitors.size;
        return this._limit - used;
    }

    // Walk r's tree, folder by folder, all asynchronously; _commit() then
    // watches every folder in it, or none if there are more than fit. The walk
    // gives up early once the tree cannot fit even with nothing else added.
    _walk(r) {
        let cancellable = r.cancellable;
        let found = [r.root];
        let queue = [r.root];
        let budget = this._budget(r);
        r.walking = true;
        r.walked = null;
        let next = () => {
            if (cancellable.is_cancelled() || this._destroyed) return;
            if (found.length > budget) { r.walking = false; this._tooBig(r); this._commit(); return; }
            let dir = queue.shift();
            if (dir === undefined) { r.walking = false; r.walked = found; this._commit(); return; }
            listFolders(dir, cancellable, subs => {
                for (let s of subs) { found.push(s); queue.push(s); }
                next();
            });
        };
        next();
    }

    // Trees take their folders in the order they were given, each against what
    // the ones before it actually use, so which trees are watched does not
    // depend on which walk happened to finish first.
    _commit() {
        if (this._destroyed) return;
        for (let r of this._roots.values()) {
            if (r.walking) return;            // wait for it: it comes first
            if (!r.walked) continue;
            let dirs = r.walked;
            r.walked = null;
            if (dirs.length > this._budget(r)) this._tooBig(r);
            else this._monitorAll(r, dirs);
        }
    }

    _monitorAll(r, dirs) {
        let monitors = new Map();
        try {
            for (let dir of dirs) {
                let mon = Gio.File.new_for_path(dir).monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
                let id = mon.connect('changed', (m, file, other, type) => this._onEvent(r, dir, file, other, type));
                monitors.set(dir, [mon, id]);
            }
        } catch(e) {
            // Out of inotify watches, say: poll this tree instead.
            for (let [mon, id] of monitors.values()) { mon.disconnect(id); mon.cancel(); }
            Utils.warn('Could not watch ' + r.root + ' for new images (' + e.message + '); checking every ' +
                Math.round(this._pollSecs / 60) + ' min instead');
            this._poll(r);
            return;
        }
        for (let [mon, id] of r.monitors.values()) { mon.disconnect(id); mon.cancel(); }
        r.monitors = monitors;
    }

    _tooBig(r) {
        for (let [mon, id] of r.monitors.values()) { mon.disconnect(id); mon.cancel(); }
        r.monitors.clear();
        r.tooBig = true;
        if (!this._warned.has(r.root)) {
            this._warned.add(r.root);
            Utils.warn(r.root + ' has more than ' + this._limit + ' folders to watch; new images there are ' +
                'picked up every ' + Math.round(this._pollSecs / 60) + ' min instead');
        }
        this._poll(r);
    }

    _poll(r) {
        if (r.pollId || this._destroyed) return;
        r.pollId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, this._pollSecs, () => {
            if (this._onChange) this._onChange(r.root);
            return GLib.SOURCE_CONTINUE;
        });
    }

    // One file monitor event in folder `dir` of tree r.
    _onEvent(r, dir, file, other, type) {
        if (this._destroyed || r.cancellable.is_cancelled()) return;
        let names = [file, other].filter(f => f).map(f => f.get_basename());
        if (names.every(n => n.startsWith('.'))) return;   // hidden: find skips them too
        let path = file.get_path();
        switch (type) {
        case EV.CREATED:
        case EV.MOVED_IN:
        case EV.RENAMED:
            if (names.some(n => Utils.isImageFile(n))) { this._changed(r, false); return; }
            // Not an image: matters only if it is a folder (its images join, and it is watched).
            isFolder(type === EV.RENAMED && other ? other : file, r.cancellable, yes => {
                if (yes) this._changed(r, true);
            });
            return;
        case EV.DELETED:
        case EV.MOVED_OUT:
            if (r.monitors.has(path)) { this._changed(r, true); return; }   // a watched folder went
            if (Utils.isImageFile(names[0])) this._changed(r, false);
            return;
        default:
            return;   // content or attribute changes: the set of images is the same
        }
    }

    // Report the change once things have been quiet for settleMs; walk the tree
    // again first if folders came or went.
    _changed(r, foldersChanged) {
        if (this._destroyed || r.cancellable.is_cancelled()) return;   // released meanwhile
        if (foldersChanged) r.rewalk = true;
        if (r.settleId) GLib.source_remove(r.settleId);
        r.settleId = GLib.timeout_add(GLib.PRIORITY_LOW, this._settleMs, () => {
            r.settleId = 0;
            if (r.rewalk) { r.rewalk = false; this._walk(r); }
            if (this._onChange) this._onChange(r.root);
            return GLib.SOURCE_REMOVE;
        });
    }
};

// The subfolders of dir that the image scan would enter (not hidden, not a
// symbolic link), read asynchronously. done(paths); [] on any error.
var listFolders = function(dir, cancellable, done) {
    let folder = Gio.File.new_for_path(dir);
    let out = [];
    folder.enumerate_children_async('standard::name,standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
        GLib.PRIORITY_LOW, cancellable, (f, res) => {
            let en;
            try { en = f.enumerate_children_finish(res); } catch(e) { done(out); return; }
            let step = () => {
                en.next_files_async(LIST_BATCH, GLib.PRIORITY_LOW, cancellable, (e2, res2) => {
                    let infos;
                    try { infos = e2.next_files_finish(res2); } catch(e) { infos = null; }
                    if (!infos || !infos.length) {
                        e2.close_async(GLib.PRIORITY_LOW, null, (e3, r3) => {
                            try { e3.close_finish(r3); } catch(e) { /* nothing to do */ }
                        });
                        done(out);
                        return;
                    }
                    for (let info of infos) {
                        let name = info.get_name();
                        if (info.get_file_type() === Gio.FileType.DIRECTORY && !name.startsWith('.'))
                            out.push(dir + '/' + name);
                    }
                    step();
                });
            };
            step();
        });
};

// Whether file is a folder (not followed if it is a link). done(bool).
function isFolder(file, cancellable, done) {
    file.query_info_async('standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_LOW,
        cancellable, (f, res) => {
            let yes = false;
            try { yes = f.query_info_finish(res).get_file_type() === Gio.FileType.DIRECTORY; } catch(e) { /* gone */ }
            done(yes);
        });
}
