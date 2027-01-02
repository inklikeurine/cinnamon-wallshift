// ThumbnailCache.js — Async thumbnail generation and on-disk cache management.
//
// Cache directory: <base>/thumbnails/, the applet's base being ~/.cache/wallshift
// (0.3.0; it was ~/.local/share/wallshift — moveOldCache() carries it over).
// Cache key: thumbKey(absolute image path) + size suffix + '.jpg'
//   250×140 (landscape, medium): _l250    140×250 (portrait, medium): _p250
//   any other size W×H:          _WxH     (the carousel's small / large sizes)
//
// Thumbnails are made by `imagetool.py thumbs`, many per process: starting Python
// costs about ten times one thumbnail, so requests made together (the carousel
// asks for a screenful in one go) are gathered on the next idle and split over at
// most MAX_WORKERS processes. Each result arrives as its own line, so a thumbnail
// shows as soon as it is ready, not when its whole batch is. Requests are queued,
// never dropped.
//
// precache() makes the thumbnails the carousel will want before it asks (0.3.0):
// one worker at most, at low CPU priority, small batches, and only while no
// carousel request is waiting — those always go first.

const GLib = imports.gi.GLib;
const Gio  = imports.gi.Gio;

const Extension = imports.ui.extension;
const Me = Extension.getCurrentExtension();
const Utils = Me.imports.modules.Utils;

const MAX_WORKERS = 2;
const MAX_BATCH   = 16;
const LIST_BATCH  = 200;     // directory entries read per step when cleaning up
const BG_BATCH    = 8;       // background thumbnails per worker run: small, so it yields quickly

// The files this cache writes: <md5 of the image path><size suffix>.jpg, and the
// .part file imagetool writes first. Anything else in the folder is left alone.
const CACHE_NAME = /^([0-9a-f]{32})_[0-9a-z]+\.jpg(\.part)?$/;

// Thumbnail format version, hashed into every cache name. Raised when thumbnails
// already made would now come out differently, so they are all made again and
// the clean-up (prune) deletes the old ones. 1: up to 0.2.3, the path alone was
// hashed; 2: photos turned upright by their EXIF orientation (#7).
const THUMB_VERSION = 2;

var thumbKey = function(imagePath) {
    return GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, THUMB_VERSION + ':' + imagePath, -1);
};

// The medium sizes keep their pre-0.1.0 suffixes so existing caches stay valid.
function sizeSuffix(w, h) {
    if (w === 250 && h === 140) return '_l250';
    if (w === 140 && h === 250) return '_p250';
    return '_' + w + 'x' + h;
}

var ThumbnailCache = class ThumbnailCache {

    // baseDir: the applet's cache folder (thumbnails go in baseDir/thumbnails).
    // toolPath: absolute path of imagetool.py in the applet folder.
    constructor(baseDir, toolPath) {
        this._cacheDir   = baseDir + '/thumbnails';
        this._toolPath   = toolPath;
        this._workers    = 0;
        this._queue      = [];       // pending { imagePath, w, h, cachePath, callbacks[] }
        this._inFlight   = new Map(); // cachePath → callbacks[] (jobs a worker has been given)
        this._drainId    = 0;        // idle source that gathers this tick's requests
        this._known      = new Set(); // cache files seen valid (or made) this session: no stat again
        this._stale      = new Set(); // cache files found unreadable: made again on the next request
        this._cleaning   = null;      // Gio.Cancellable of a prune() in progress
        this._background = [];        // precache() jobs not started yet, in order
        this._bgWorkers  = 0;         // workers running background jobs (0 or 1)
        this._bgListing  = null;      // Gio.Cancellable of precache()'s look at the folder
        this._bgMade     = 0;
        this._bgDone     = null;      // precache()'s done(made), once its list is worked off
        this._destroyed  = false;
        Utils.ensureDir(this._cacheDir);
    }

    // Drop every queued job and ignore the results of the ones already running.
    // Called when the applet leaves the panel: a worker that is mid-way finishes
    // on its own and its files stay in the cache for next time, but no callback
    // into a torn-down carousel is made.
    destroy() {
        this._destroyed = true;
        if (this._drainId) { GLib.source_remove(this._drainId); this._drainId = 0; }
        if (this._cleaning) { this._cleaning.cancel(); this._cleaning = null; }
        if (this._bgListing) { this._bgListing.cancel(); this._bgListing = null; }
        this._background = [];
        this._bgDone    = null;
        this._queue     = [];
        this._inFlight.clear();
        this._known.clear();
        this._stale.clear();
    }

    // Returns the expected cache path for an image at w×h px.
    // Does NOT check whether the file exists — use ensureThumbnail for that.
    getThumbnailPath(imagePath, w, h) {
        return this._cacheDir + '/' + thumbKey(imagePath) + sizeSuffix(w, h) + '.jpg';
    }

    // Ensures a thumbnail exists for the given image.
    //
    // If the cache file is already on disk, fires callback(null, cachePath) immediately.
    // Otherwise queues it for imagetool.py (async). A request for a file that is
    // already queued or being made joins that job rather than adding a duplicate.
    // A file is looked at on disk once per session (one stat); after that, or once
    // made, it is known, until invalidate() says it turned out unreadable.
    //
    // callback: function(err, cachePath)
    ensureThumbnail(imagePath, w, h, callback) {
        let cachePath = this.getThumbnailPath(imagePath, w, h);

        if (!this._stale.has(cachePath) &&
                (this._known.has(cachePath) || this._cacheFileValid(cachePath))) {
            this._known.add(cachePath);
            callback(null, cachePath);
            return;
        }

        if (this._inFlight.has(cachePath)) {
            this._inFlight.get(cachePath).push(callback);
            return;
        }
        let queued = this._queue.find(j => j.cachePath === cachePath);
        if (queued) {
            queued.callbacks.push(callback);
            return;
        }

        this._queue.push({ imagePath, w, h, cachePath, callbacks: [callback] });
        this._scheduleDrain();
    }

    // A cache file could not be read after all (corrupt, or deleted behind our
    // back): the next request makes it again. Nothing is deleted here: imagetool
    // replaces the file in one rename, and a delete racing that would remove the
    // new one.
    invalidate(cachePath) {
        this._known.delete(cachePath);
        this._stale.add(cachePath);
    }

    // Delete the thumbnails of every image not in `imagePaths` (the images the
    // pools hold now: trashed, deleted or moved ones are not), thumbnails made
    // by an older THUMB_VERSION, and any .part
    // file a crashed run left. All in the background, a batch of directory
    // entries at a time. done(removed, bytes) when finished (not after destroy()).
    prune(imagePaths, done) {
        if (this._destroyed || this._cleaning) return;
        let keep = new Set();
        for (let p of imagePaths) keep.add(thumbKey(p));
        let cancellable = new Gio.Cancellable();
        this._cleaning = cancellable;
        deleteFiles(this._cacheDir, name => {
            let m = CACHE_NAME.exec(name);
            if (!m) return false;                 // not ours
            if (m[2]) return true;                // a leftover .part
            return !keep.has(m[1]);
        }, cancellable, (removed, bytes, names) => {
            if (this._cleaning === cancellable) this._cleaning = null;
            for (let n of names) this._known.delete(this._cacheDir + '/' + n);
            if (!cancellable.is_cancelled() && done) done(removed, bytes);
        });
    }

    // Make, in the background, the thumbnails in `jobs` ([{ imagePath, w, h }],
    // most wanted first) that are not in the cache yet. Which ones are there is
    // read from one listing of the folder, not a check per image. A newer call
    // replaces the jobs of an older one that have not started. done(made) once
    // they are all worked off (not after destroy(), nor when replaced).
    precache(jobs, done) {
        if (this._destroyed) return;
        if (this._bgListing) this._bgListing.cancel();
        this._background = [];
        this._bgDone = null;
        let cancellable = new Gio.Cancellable();
        this._bgListing = cancellable;
        listFiles(this._cacheDir, cancellable, sizes => {
            if (cancellable.is_cancelled() || this._destroyed) return;
            this._bgListing = null;
            let seen = new Set();
            let todo = [];
            for (let j of jobs) {
                let cachePath = this.getThumbnailPath(j.imagePath, j.w, j.h);
                if (seen.has(cachePath)) continue;
                seen.add(cachePath);
                if (this._stale.has(cachePath)) { todo.push({ imagePath: j.imagePath, w: j.w, h: j.h, cachePath }); continue; }
                if (sizes.get(cachePath.substring(cachePath.lastIndexOf('/') + 1)) > 0) {
                    this._known.add(cachePath);          // there: no stat for it later either
                    continue;
                }
                todo.push({ imagePath: j.imagePath, w: j.w, h: j.h, cachePath });
            }
            this._background = todo;
            this._bgMade = 0;
            this._bgDone = done || null;
            this._scheduleDrain();
            this._maybeBackgroundDone();
        });
    }

    // ── Internal ───────────────────────────────────────────────────────────────

    _maybeBackgroundDone() {
        if (this._background.length || this._bgWorkers || !this._bgDone || this._destroyed) return;
        let done = this._bgDone;
        this._bgDone = null;
        done(this._bgMade);
    }

    _scheduleDrain() {
        if (this._drainId || this._destroyed) return;
        this._drainId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._drainId = 0;
            this._drain();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Hand the queue to free workers, split evenly (at most MAX_BATCH each). Only
    // when no request waits, one free worker takes a small background batch.
    _drain() {
        while (!this._destroyed && this._workers < MAX_WORKERS && this._queue.length > 0) {
            let free = MAX_WORKERS - this._workers;
            let size = Math.min(MAX_BATCH, Math.ceil(this._queue.length / free));
            let batch = this._queue.splice(0, size);
            for (let job of batch) this._inFlight.set(job.cachePath, job.callbacks);
            this._runBatch(batch, false);
        }
        if (this._destroyed || this._queue.length || this._bgWorkers || this._workers >= MAX_WORKERS) return;
        let batch = [];
        while (batch.length < BG_BATCH && this._background.length) {
            let job = this._background.shift();
            // Made, being made or asked for meanwhile: nothing to do for it.
            if (this._known.has(job.cachePath) || this._inFlight.has(job.cachePath)) continue;
            batch.push(job);
        }
        if (!batch.length) { this._maybeBackgroundDone(); return; }
        for (let job of batch) this._inFlight.set(job.cachePath, []);
        this._runBatch(batch, true);
    }

    // Returns false if the cache file is missing, empty, or unreadable (one stat).
    // An empty file is left by older versions whose thumbnail run failed mid-write.
    _cacheFileValid(cachePath) {
        try {
            let info = Gio.File.new_for_path(cachePath)
                .query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null);
            return info.get_size() > 0;
        } catch(e) {
            return false;
        }
    }

    _runBatch(batch, background) {
        this._workers++;
        if (background) this._bgWorkers++;
        let pending = new Map(batch.map(job => [job.cachePath, job]));
        let noise = [];   // anything imagetool printed that is not a result line

        let settle = (cachePath, message) => {
            let job = pending.get(cachePath);
            if (!job) return;
            pending.delete(cachePath);
            let callbacks = this._inFlight.get(cachePath) || [];
            this._inFlight.delete(cachePath);
            if (this._destroyed) return;
            if (message) {
                Utils.warn('Thumbnail failed for ' + job.imagePath + ': ' + message);
                for (let cb of callbacks) cb(new Error('thumbnail generation failed'), null);
            } else {
                this._stale.delete(cachePath);
                this._known.add(cachePath);
                if (background) this._bgMade++;
                for (let cb of callbacks) cb(null, cachePath);
            }
        };

        let jobs = batch.map(job => [job.imagePath, job.w, job.h, job.cachePath]);
        let argv = ['/usr/bin/python3', this._toolPath, 'thumbs', JSON.stringify(jobs)];
        if (background) argv.push('--background');   // imagetool lowers its own priority
        Utils.spawnLines(argv, line => {
            let msg = null;
            try { msg = JSON.parse(line); } catch(e) { /* not a result line */ }
            if (msg && typeof msg.output === 'string') settle(msg.output, msg.ok ? null : (msg.error || 'failed'));
            else if (line.trim()) noise.push(line.trim());
        }, (err, exitCode) => {
            this._workers--;
            if (background) this._bgWorkers--;
            // Jobs the worker never reported on (it crashed or could not start).
            let reason = (err && err.message) || noise.slice(-1)[0] || 'imagetool exited ' + exitCode;
            for (let cachePath of [...pending.keys()]) settle(cachePath, reason);
            this._drain();
            if (background) this._maybeBackgroundDone();
        });
    }
};

// The regular files in dir and their sizes, read asynchronously a batch at a
// time. done(Map name → size); empty on any error.
var listFiles = function(dir, cancellable, done) {
    let sizes = new Map();
    Gio.File.new_for_path(dir).enumerate_children_async('standard::name,standard::type,standard::size',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_LOW, cancellable, (f, res) => {
            let en;
            try { en = f.enumerate_children_finish(res); } catch(e) { done(sizes); return; }
            let step = () => {
                en.next_files_async(LIST_BATCH, GLib.PRIORITY_LOW, cancellable, (e2, res2) => {
                    let infos = null;
                    try { infos = e2.next_files_finish(res2); } catch(e) { /* cancelled or gone */ }
                    if (!infos || !infos.length) {
                        e2.close_async(GLib.PRIORITY_LOW, null, (e3, r3) => {
                            try { e3.close_finish(r3); } catch(e) { /* nothing to do */ }
                        });
                        done(sizes);
                        return;
                    }
                    for (let info of infos)
                        if (info.get_file_type() === Gio.FileType.REGULAR) sizes.set(info.get_name(), info.get_size());
                    step();
                });
            };
            step();
        });
};

// Delete, in the background, the files in `dir` (not its subfolders) for which
// wanted(name) is true: entries are listed LIST_BATCH at a time and each batch
// is deleted before the next is read. done(removed, bytes, names) at the end,
// also after an error or cancel. Never throws.
var deleteFiles = function(dir, wanted, cancellable, done) {
    let removed = 0, bytes = 0, names = [];
    let folder = Gio.File.new_for_path(dir);
    let end = (enumerator) => {
        if (enumerator) enumerator.close_async(GLib.PRIORITY_LOW, null, (e, r) => {
            try { e.close_finish(r); } catch(err) { /* nothing to do */ }
        });
        done(removed, bytes, names);
    };
    folder.enumerate_children_async('standard::name,standard::type,standard::size',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_LOW, cancellable, (f, res) => {
            let enumerator;
            try { enumerator = f.enumerate_children_finish(res); } catch(e) { end(null); return; }
            let step = () => {
                enumerator.next_files_async(LIST_BATCH, GLib.PRIORITY_LOW, cancellable, (en, res2) => {
                    let infos;
                    try { infos = en.next_files_finish(res2); } catch(e) { end(en); return; }
                    if (!infos.length) { end(en); return; }
                    let batch = infos.filter(i => i.get_file_type() === Gio.FileType.REGULAR && wanted(i.get_name()));
                    let left = batch.length;
                    if (!left) { step(); return; }
                    for (let info of batch) {
                        let name = info.get_name(), size = info.get_size();
                        folder.get_child(name).delete_async(GLib.PRIORITY_LOW, cancellable, (file, res3) => {
                            try { file.delete_finish(res3); removed++; bytes += size; names.push(name); }
                            catch(e) { /* gone already, or cancelled */ }
                            if (--left === 0) {
                                if (cancellable && cancellable.is_cancelled()) end(en);
                                else step();
                            }
                        });
                    }
                });
            };
            step();
        });
};

// Thumbnails used to live in oldDir (~/.local/share/wallshift/thumbnails). Move
// the folder to newDir with one rename when it can (same disk, newDir not there
// yet); otherwise delete the old files in the background and remove the folder.
// Returns 'none', 'moved' or 'removing'.
var moveOldCache = function(oldDir, newDir) {
    if (!Utils.dirExists(oldDir)) return 'none';
    Utils.ensureDir(newDir.substring(0, newDir.lastIndexOf('/')));
    if (!Utils.dirExists(newDir)) {
        try {
            // NO_FALLBACK_FOR_MOVE: a rename only, never a copy of every file.
            Gio.File.new_for_path(oldDir).move(Gio.File.new_for_path(newDir),
                Gio.FileCopyFlags.NO_FALLBACK_FOR_MOVE, null, null);
            return 'moved';
        } catch(e) { /* another disk: delete instead */ }
    }
    deleteFiles(oldDir, name => CACHE_NAME.test(name), null, () => {
        Gio.File.new_for_path(oldDir).delete_async(GLib.PRIORITY_LOW, null, (f, res) => {
            try { f.delete_finish(res); } catch(e) { /* something else is in it: keep it */ }
        });
    });
    return 'removing';
};
