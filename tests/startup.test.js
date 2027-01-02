// Starting rotation (0.4.0): once the monitors are known, the folders are scanned,
// the saved pictures go back up and the timer starts. A monitor or settings change
// made while that scan is still running starts a scan of its own; the start must
// still be completed, once, by whichever finishes.
// The real applet.js, with folder scans that finish only when the test says so.
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
const appletDir = ARGV[0];
imports.searchPath.unshift(ARGV[2] + '/support');
const L = imports.appletLoader;
const { WallshiftApplet, require } = L.load(T, appletDir);
const { ImagePool } = require('./modules/ImagePool');

const scans = [];            // the callbacks of the scans not yet finished, oldest first
ImagePool.prototype.scan = function(done) { scans.push(done); };
const finishScans = newestFirst => {
    const held = scans.splice(0);
    if (newestFirst) held.reverse();
    for (const done of held) done();
};

// An applet just before the monitors are known. opts.paused: rotation is paused.
function starting(opts) {
    scans.length = 0;
    const a = Object.create(WallshiftApplet.prototype);
    const log = [];
    let monitors = [{ name: 'DP-1' }, { name: 'HDMI-1' }];
    a.log = log;
    a.setMonitors = m => { monitors = m; };
    a._monitorsReady = false;
    a._startPending = false;
    a._poolGen = 0;
    a._imagePools = new Map();
    a._syncPool = null;
    a._globalFolder = '/nonexistent';
    a._monitorConfig = { monitors: {} };
    a._monitorManager = { getMonitors: () => monitors };
    a._stateManager = {
        isPaused: () => !!(opts && opts.paused),
        isMonitorPaused: () => false,
        getTrashedPaths: () => [],
        getMonitorRecord: () => ({ currentImage: '/w/saved.jpg' }),
    };
    a._updateTooltip = () => {};
    a._schedulePrune = () => {};
    a._schedulePrecache = () => {};
    a._restoreAssignments = list => Object.fromEntries(list.map(m => [m.name, { path: '/w/saved.jpg' }]));
    a._applyImages = (_m, _a, isNew) => log.push(isNew ? 'compose new' : 'compose saved');
    a._changeWallpaper = () => log.push('change');
    a._startTimer = () => { log.push('timer'); };
    return a;
}
const timers = a => a.log.filter(x => x === 'timer').length;

// The applet's settings callbacks, as _bindSettings registers them.
function settingsCallbacks(a) {
    const bound = {};
    a._settings = { bind: (key, _prop, cb) => { bound[key] = cb; } };
    a._bindSettings();
    return bound;
}

T.run('start: the saved pictures go back up and the timer starts', () => {
    const a = starting();
    a._onMonitorsReady();
    T.eq(a.log, [], 'not before the folders are scanned');
    finishScans();
    T.eq(a.log, ['compose saved', 'timer']);
});

T.run('start while paused: the pictures go up, no timer', () => {
    const a = starting({ paused: true });
    a._onMonitorsReady();
    finishScans();
    T.eq(a.log, ['compose saved']);
});

T.run('a monitor change during the first scan still starts the timer, once', () => {
    for (const newestFirst of [false, true]) {
        const a = starting();
        a._onMonitorsReady();
        const one = [{ name: 'DP-1' }];
        a.setMonitors(one);
        a.onMonitorsChanged(one);                 // switched off before the scan ended
        finishScans(newestFirst);
        T.eq(a.log, ['compose saved', 'timer'], newestFirst ? 'new scan first' : 'old scan first');
    }
});

T.run('a settings change during the first scan still starts the timer, once', () => {
    for (const key of ['global-folder', 'sync-mode', 'image-order']) {
        const a = starting();
        const changed = settingsCallbacks(a);
        a._onMonitorsReady();
        changed[key]();
        finishScans();
        T.eq(a.log, ['change', 'timer'], key);
    }
});

T.run('a change in the monitor settings file during the first scan still starts the timer', () => {
    const a = starting();
    a._lastRefreshToken = 0;
    a._loadMonitorConfig = () => {};
    a._onMonitorsReady();
    a._onMonitorConfigChanged();
    finishScans();
    T.eq(a.log, ['change', 'timer']);
});

T.run('once started, a monitor or settings change leaves the running timer alone', () => {
    const a = starting();
    const changed = settingsCallbacks(a);
    a._onMonitorsReady();
    finishScans();
    a.onMonitorsChanged([{ name: 'DP-1' }]);
    finishScans();
    changed['global-folder']();
    finishScans();
    T.eq(timers(a), 1);
});

T.exit();
