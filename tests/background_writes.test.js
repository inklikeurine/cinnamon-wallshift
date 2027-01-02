// Fewer and non-blocking writes per wallpaper change (0.3.0): state.json is
// written in the background, one write at a time, bursts coalesced, and a
// final synchronous write on removal is never overtaken by an older one.
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
const GLib = imports.gi.GLib;
const appletDir = ARGV[0];
const require = T.makeRequire(appletDir);
const StateManager = require('./modules/StateManager').StateManager;

function wait(ms) {
    const loop = new GLib.MainLoop(null, false);
    GLib.timeout_add(GLib.PRIORITY_LOW, ms, () => { loop.quit(); return GLib.SOURCE_REMOVE; });
    loop.run();
}
const onDisk = dir => JSON.parse(T.readFile(dir + '/state.json'));

T.run('state.json is written in the background, never on the main loop (0.3.0)', () => {
    const dir = T.tmpDir('state-bg');
    const sm = new StateManager(dir);
    sm.load();
    let syncWrites = 0;
    const realSync = sm._writeSync.bind(sm);
    sm._writeSync = () => { syncWrites++; realSync(); };
    sm.setPaused(true);
    wait(800);
    T.eq(onDisk(dir).paused, true, 'written');
    T.eq(syncWrites, 0, 'by the background write, not the blocking one');
    T.eq(sm._writing, null, 'and finished');
    T.ok(!GLib.file_test(dir + '/state.json~', GLib.FileTest.EXISTS), 'no backup file left');
});

T.run('a burst is one write; a change during a write is written after it (0.3.0)', () => {
    const dir = T.tmpDir('state-burst');
    const sm = new StateManager(dir);
    sm.load();
    let writes = 0;
    const realAsync = sm._writeAsync.bind(sm);
    sm._writeAsync = () => { writes++; realAsync(); };
    for (let i = 0; i < 20; i++) sm.setMonitorPaused('M' + i, true);
    wait(800);
    T.eq(writes, 1, 'twenty changes in a burst: one write');
    T.eq(onDisk(dir).pausedMonitors.length, 20);

    // A write in flight, and the state changes again meanwhile.
    sm._writeAsync = realAsync;
    sm.setPaused(true);
    sm._writeAsync();                 // starts writing paused = true
    T.ok(sm._writing !== null, 'write in flight');
    sm.setPaused(false);
    sm._writeAsync();                 // must not start a second, concurrent write
    T.eq(sm._dirty, true, 'remembered for after');
    wait(800);
    T.eq(onDisk(dir).paused, false, 'the later state is what ends up on disk');
    T.eq([sm._writing, sm._dirty], [null, false]);
});

T.run('saveSync() on removal wins over a background write still running (0.3.0)', () => {
    const dir = T.tmpDir('state-final');
    const sm = new StateManager(dir);
    sm.load();
    sm.setMonitorCurrentImage('DP-1', '/w/old.jpg');
    sm._writeAsync();                 // older content in flight
    sm.setMonitorCurrentImage('DP-1', '/w/new.jpg');
    sm.saveSync();
    T.eq(onDisk(dir).monitors['DP-1'].currentImage, '/w/new.jpg', 'written at once');
    T.eq(sm._finalAgain, true, 'and once more after the write in flight');
    wait(500);
    T.eq(onDisk(dir).monitors['DP-1'].currentImage, '/w/new.jpg', 'the older write never wins');
    T.eq([sm._writing, sm._finalAgain], [null, false], 'all settled');
});

T.exit();
