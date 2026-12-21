// Slideshow.js — Cinnamon's own slideshow, and Wallshift keeping out of its way (Q7).
//
// Someone who adds Wallshift wants Wallshift to rotate the wallpaper, and both
// running means pictures flicking between the two. So on the monitors Wallshift
// rotates ("managed" monitors), Cinnamon's slideshow is turned off, in the same
// write as Wallshift's first pictures, with a one-time notice. If the user turns
// it back on, Wallshift does not fight: it pauses those monitors and says why.
// Resuming a monitor in Wallshift turns the slideshow off there again.
//
// Cinnamon 6.8: the slideshow is a switch on each monitor's entry in the wallpaper
// list; BackgroundList.js does the turning off and the watching.
// Cinnamon 6.6: one switch for every monitor, the key slideshow-enabled in
// org.cinnamon.desktop.background.slideshow; LegacySlideshow below.
//
// Which monitors are managed, the one-time notice texts and the 6.6 switch are
// here; applet.js acts on them.

const Gio = imports.gi.Gio;

const Utils = require('./modules/Utils');   // relative to the applet dir, as in applet.js
const _ = Utils._;

var SCHEMA = 'org.cinnamon.desktop.background.slideshow';
var KEY    = 'slideshow-enabled';

// The monitors Wallshift rotates: enabled in Wallshift, and not paused (a paused
// monitor is left as it is, so a slideshow the user switched on there stays on).
// In Sync mode the per-monitor pause does not apply, as in Rotation.advance.
//   view.slot(name) → { enabled }, view.isPaused(name), as Rotation.js's view
// Returns the connector names.
var managedMonitors = function(view, monitors, sync) {
    return monitors
        .filter(m => view.slot(m.name).enabled && (sync || !view.isPaused(m.name)))
        .map(m => m.name);
};

// ── What the user is told ──────────────────────────────────────────────────────
// names: the display names of the monitors. everyMonitor: Cinnamon 6.6, where the
// slideshow is one switch for all of them.

var turnedOffText = function(names, everyMonitor) {
    if (everyMonitor)
        return _('Cinnamon\u2019s slideshow was turned off, because Wallshift now changes the wallpaper. To use the slideshow instead, turn it on in System Settings \u2192 Backgrounds: Wallshift then pauses.');
    return Utils.ngettext(
        'Cinnamon\u2019s slideshow was turned off on %s, because Wallshift now changes its wallpaper. To use the slideshow there instead, turn it on in System Settings \u2192 Backgrounds: Wallshift then pauses that monitor.',
        'Cinnamon\u2019s slideshow was turned off on %s, because Wallshift now changes their wallpaper. To use the slideshow there instead, turn it on in System Settings \u2192 Backgrounds: Wallshift then pauses those monitors.',
        names.length).replace('%s', names.join(', '));
};

var pausedText = function(names, everyMonitor) {
    if (everyMonitor)
        return _('Cinnamon\u2019s slideshow was turned on, so Wallshift paused rotation. Resume a monitor in the Wallshift menu to turn the slideshow off again.');
    return Utils.ngettext(
        'Cinnamon\u2019s slideshow was turned on for %s, so Wallshift paused that monitor. Resume it in the Wallshift menu to turn the slideshow off again.',
        'Cinnamon\u2019s slideshow was turned on for %s, so Wallshift paused those monitors. Resume them in the Wallshift menu to turn the slideshow off again.',
        names.length).replace('%s', names.join(', '));
};

// ── Cinnamon 6.6: the one switch ───────────────────────────────────────────────

var LegacySlideshow = class LegacySlideshow {

    // onTurnedOn(): the user turned the slideshow on (read from the switch: a
    // change that left it off, Wallshift's own included, does nothing).
    constructor(onTurnedOn) {
        this._settings = null;
        this._signalId = 0;
        this._onTurnedOn = onTurnedOn;
        try {
            this._settings = new Gio.Settings({ schema_id: SCHEMA });
            this._signalId = this._settings.connect('changed::' + KEY, () => {
                if (this.isOn() && this._onTurnedOn) this._onTurnedOn();
            });
        } catch (e) {
            Utils.warn('Cinnamon\'s slideshow setting is not available: ' + e.message);
            this._settings = null;
        }
    }

    isOn() {
        try {
            return !!this._settings && this._settings.get_boolean(KEY);
        } catch (e) {
            return false;
        }
    }

    // Turn the slideshow off. True when it was on and this turned it off.
    turnOff() {
        if (!this.isOn()) return false;
        try {
            this._settings.set_boolean(KEY, false);
            return true;
        } catch (e) {
            Utils.warn('Could not turn off Cinnamon\'s slideshow: ' + e.message);
            return false;
        }
    }

    destroy() {
        if (this._settings && this._signalId) this._settings.disconnect(this._signalId);
        this._signalId = 0;
        this._settings = null;
        this._onTurnedOn = null;
    }
};
