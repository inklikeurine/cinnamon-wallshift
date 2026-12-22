// Cinnamon 6.6's own slideshow (0.4.0, Q7): there it is one switch for every monitor,
// slideshow-enabled in org.cinnamon.desktop.background.slideshow. When Wallshift
// writes its wallpaper the switch goes off, once and with a notice; if the user turns
// it back on, every monitor Wallshift rotates is paused. GSettings runs in memory here.
imports.gi.GLib.setenv('GSETTINGS_BACKEND', 'memory', true);   // before any Gio.Settings: never the real desktop
imports.searchPath.unshift(ARGV[1]);
const T = imports.lib;
const Gio = imports.gi.Gio;
const appletDir = ARGV[0];
imports.searchPath.unshift(ARGV[2] + '/support');
const L = imports.appletLoader;
const { notified } = L;
const { WallshiftApplet, require } = L.load(T, appletDir);
const Slideshow = require('./modules/Slideshow');

const settings = () => new Gio.Settings({ schema_id: 'org.cinnamon.desktop.background.slideshow' });
const KEY = 'slideshow-enabled';

T.run('the 6.6 switch: turned off once, and the user turning it on is heard (Q7)', () => {
    const s = settings();
    s.set_boolean(KEY, true);
    let heard = 0;
    const sl = new Slideshow.LegacySlideshow(() => { heard++; });
    T.eq(sl.isOn(), true);
    T.eq(sl.turnOff(), true, 'it was on, and Wallshift turned it off');
    T.eq([s.get_boolean(KEY), heard], [false, 0], 'its own change is not "the user turned it on"');
    T.eq(sl.turnOff(), false, 'already off: nothing to do, nothing to say');
    s.set_boolean(KEY, true);
    T.eq(heard, 1, 'the user turning it on');
    s.set_boolean(KEY, false);
    T.eq(heard, 1, 'turning it off again is not heard');
    const gs = sl._settings, id = sl._signalId;
    T.ok(imports.gi.GObject.signal_handler_is_connected(gs, id), 'listening while running');
    sl.destroy();
    T.ok(!imports.gi.GObject.signal_handler_is_connected(gs, id), 'the signal is disconnected by destroy()');
    s.set_boolean(KEY, true);
    T.eq(heard, 1, 'nothing after destroy()');
    s.set_boolean(KEY, false);
});

const MONS = [
    { name: 'DP-1',   displayName: 'ACME 27Q', primary: true },
    { name: 'HDMI-1', displayName: 'Contoso U32' },
    { name: 'DP-2',   displayName: 'DP-2' },
];
function fakeApplet(paused) {
    const a = Object.create(WallshiftApplet.prototype);
    const p = new Set(paused || []);
    a._destroyed = false;
    a._compositeInProgress = false;
    a._monitorConfig = { monitors: { 'DP-2': { enabled: false } } };
    a._globalFolder = '/w';
    a._monitorManager = { getMonitors: () => MONS };
    a._backgroundList = null;
    a._stateManager = {
        isMonitorPaused: n => p.has(n),
        setMonitorPaused: (n, v) => { v ? p.add(n) : p.delete(n); },
        getMonitorRecord: () => null,
    };
    a._compositor = { compose: (m, as, cb) => cb(null, '/c/current_wallpaper_0.jpg', 'spanned') };
    a._applyWallpaper = () => { a.wrote = (a.wrote || []).concat([settings().get_boolean(KEY)]); };
    a._wallpaperChanged = () => {};
    a._checkPending = () => {};
    a._updateTooltip = () => {};
    return a;
}

T.run('on Cinnamon 6.6 the slideshow goes off just before Wallshift\'s picture, with one notice (Q7)', () => {
    settings().set_boolean(KEY, true);
    const a = fakeApplet();
    a._slideshow = new Slideshow.LegacySlideshow(() => {});
    notified.length = 0;
    a._compose(MONS, {}, false, null);
    T.eq(a.wrote, [false], 'the switch was already off when the picture was written');
    T.eq(notified.length, 1, 'one notice');
    T.eq(notified[0][1], 'Wallshift turned off Cinnamon\u2019s slideshow. Removing Wallshift turns it back on.');
    a._compose(MONS, {}, false, null);
    T.eq(notified.length, 1, 'the next change says nothing more');
    a._slideshow.destroy();
});

T.run('on Cinnamon 6.6 a slideshow the user turned on is left on while every monitor is paused (Q7)', () => {
    settings().set_boolean(KEY, true);
    const a = fakeApplet(['DP-1', 'HDMI-1']);      // DP-2 is disabled in Wallshift
    a._slideshow = new Slideshow.LegacySlideshow(() => {});
    notified.length = 0;
    a._compose(MONS, {}, false, null);
    T.eq(settings().get_boolean(KEY), true, 'nothing Wallshift rotates: the switch stays on');
    T.eq(notified.length, 0);
    a._slideshow.destroy();
    settings().set_boolean(KEY, false);
});

T.run('on Cinnamon 6.6 a slideshow the user turned on is not ended by Wallshift writing the wallpaper (Q7)', () => {
    // Cinnamon 6.6 turns the slideshow off when anyone else writes picture-uri, so
    // with every monitor paused (or disabled) Wallshift writes nothing at all.
    settings().set_boolean(KEY, true);
    const a = fakeApplet(['DP-1', 'HDMI-1']);
    a._slideshow = new Slideshow.LegacySlideshow(() => {});
    let composed = 0;
    a._compositor = { compose: (m, as, cb) => { composed++; cb(null, '/c/x.jpg', 'spanned'); } };
    a._compose(MONS, {}, false, null);
    T.eq([composed, a.wrote || null], [0, null], 'no composite built, no wallpaper written');
    T.eq(a._compositeInProgress, false, 'and the applet stays ready');
    a._stateManager.setMonitorPaused('HDMI-1', false);    // one monitor resumed
    a._compose(MONS, {}, false, null);
    T.eq([composed, settings().get_boolean(KEY)], [1, false], 'a monitor Wallshift rotates again: the slideshow goes off and the picture is written');
    a._slideshow.destroy();
    settings().set_boolean(KEY, false);
});

T.run('on Cinnamon 6.6 a slideshow turned on while the composite is being built is not ended by it (Q7)', () => {
    settings().set_boolean(KEY, false);
    const a = fakeApplet();
    a._slideshow = new Slideshow.LegacySlideshow(() => a._onLegacySlideshowOn());
    let finish = null;
    a._compositor = { compose: (m, as, cb) => { finish = () => cb(null, '/c/x.jpg', 'spanned'); } };
    a._compose(MONS, {}, true, {});
    T.ok(finish, 'the composite is being built');
    settings().set_boolean(KEY, true);        // the user, meanwhile: every monitor is paused
    T.ok(a._stateManager.isMonitorPaused('DP-1') && a._stateManager.isMonitorPaused('HDMI-1'), 'paused');
    notified.length = 0;
    finish();
    T.eq(a.wrote, undefined, 'its picture is not written');
    T.eq(settings().get_boolean(KEY), true, 'the slideshow carries on');
    T.eq(a._compositeInProgress, false, 'and the applet is ready for the next change');
    a._slideshow.destroy();
    settings().set_boolean(KEY, false);
});

T.run('on Cinnamon 6.6 turning the slideshow on pauses every monitor Wallshift rotates (Q7)', () => {
    settings().set_boolean(KEY, false);
    const a = fakeApplet(['HDMI-1']);
    a._slideshow = new Slideshow.LegacySlideshow(() => a._onLegacySlideshowOn());
    notified.length = 0;
    settings().set_boolean(KEY, true);
    T.ok(a._stateManager.isMonitorPaused('DP-1'), 'DP-1 paused');
    T.ok(a._stateManager.isMonitorPaused('HDMI-1'), 'HDMI-1 stays paused');
    T.ok(!a._stateManager.isMonitorPaused('DP-2'), 'DP-2 is disabled: not Wallshift\'s to pause');
    T.eq(notified.length, 1, 'one notice');
    T.ok(/slideshow is on/.test(notified[0][1]) && /paused rotation/.test(notified[0][1]), notified[0][1]);
    a._slideshow.destroy();
    settings().set_boolean(KEY, false);
});

T.run('on Cinnamon 6.6 resuming a monitor changes its picture while the slideshow is on (Q7)', () => {
    settings().set_boolean(KEY, true);
    const a = fakeApplet();
    a._slideshow = new Slideshow.LegacySlideshow(() => {});
    a._changeMonitorWallpaper = n => { (a.changed = a.changed || []).push(n); };
    a._onMonitorResumed('HDMI-1');
    T.eq(a.changed, ['HDMI-1']);
    a._onMonitorResumed('DP-2');
    T.eq(a.changed, ['HDMI-1'], 'a monitor Wallshift leaves alone is not touched');
    settings().set_boolean(KEY, false);
    a._onMonitorResumed('DP-1');
    T.eq(a.changed, ['HDMI-1'], 'no slideshow on: resuming only resumes');
    a._slideshow.destroy();
});

T.run('removing the applet releases the 6.6 slideshow switch (Q7)', () => {
    const a = fakeApplet();
    let heard = 0;
    a._slideshow = new Slideshow.LegacySlideshow(() => { heard++; });
    a._carouselManager = null;
    a._monitorManager = null;
    a._stateManager = null;
    a.on_applet_removed_from_panel(false);
    T.eq(a._slideshow, null);
    settings().set_boolean(KEY, true);
    T.eq(heard, 0, 'its signal is disconnected');
    settings().set_boolean(KEY, false);
});

T.exit();
