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
// When Wallshift is removed for good it puts back what it switched off, and only
// that (Q8): the record of it is kept here too. applet.js acts on all of this.
//
// Which monitors are managed, the one-time notice texts, the record of what was
// switched off and the 6.6 switch are here.

const Gio = imports.gi.Gio;

const Utils = require('./modules/Utils');   // relative to the applet dir, as in applet.js
const _ = Utils._;

var SCHEMA = 'org.cinnamon.desktop.background.slideshow';
var KEY    = 'slideshow-enabled';

// The monitors Wallshift rotates: enabled in Wallshift, and not paused (a paused
// monitor is left as it is, so a slideshow the user switched on there stays on).
// In Sync mode a pause does not stop a monitor rotating (as in Rotation.advance),
// except while Cinnamon's slideshow is on there: that is a pause the slideshow
// caused, and the monitor is left alone for as long as it runs.
//   view.slot(name) → { enabled }, view.isPaused(name), as Rotation.js's view,
//   view.slideshowOn(name) → whether a slideshow runs on that monitor now
// Returns the connector names.
var managedMonitors = function(view, monitors, sync) {
    return monitors
        .filter(m => view.slot(m.name).enabled &&
                     (!view.isPaused(m.name) || (sync && !view.slideshowOn(m.name))))
        .map(m => m.name);
};

// ── What the user is told ──────────────────────────────────────────────────────
// names: the display names of the monitors. everyMonitor: Cinnamon 6.6, where the
// slideshow is one switch for all of them.

var turnedOffText = function(names, everyMonitor) {
    if (everyMonitor)
        return _('Wallshift turned off Cinnamon\u2019s slideshow. Removing Wallshift turns it back on.');
    return _('Wallshift turned off Cinnamon\u2019s slideshow on %s. Removing Wallshift turns it back on.').replace('%s', names.join(', '));
};

var pausedText = function(names, everyMonitor) {
    if (everyMonitor)
        return _('Cinnamon\u2019s slideshow is on, so Wallshift paused rotation. Resume a monitor in the Wallshift menu.');
    return Utils.ngettext(
        'Cinnamon\u2019s slideshow is on for %s, so Wallshift paused that monitor. Resume it in the Wallshift menu.',
        'Cinnamon\u2019s slideshow is on for %s, so Wallshift paused those monitors. Resume them in the Wallshift menu.',
        names.length).replace('%s', names.join(', '));
};

// ── What Wallshift switched off, for when it is removed (Q8) ───────────────────
//
// A small record, kept in Wallshift's own saved data from the moment of takeover:
//   { kind: 'list',   mode: 'mirror' | 'spanned' | null, monitors: ['DP-1', ...] }   (6.8)
//   { kind: 'switch' }                                                              (6.6)
// 'list': the connectors whose slideshow switch Wallshift turned off. mode is the
// background mode the user had, when the same change had to put Cinnamon in
// "independent" (one entry per monitor); null when it was independent already.
// The slideshow's folder, delay and order stay in Cinnamon's own entries, so they
// are not copied. 'switch': Wallshift turned off 6.6's one switch.
// Written for the Cinnamon it ran under; a record of the other kind (the user
// upgraded Cinnamon since) is of no use and is dropped.

var KIND_LIST   = 'list';
var KIND_SWITCH = 'switch';
var RESTORE_MODES = ['mirror', 'spanned'];

// What was read back from the saved data, made safe: a record of the wanted kind
// with nothing odd in it, or null (then nothing is restored, quietly).
var cleanRecord = function(raw, kind) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.kind !== kind) return null;
    if (kind === KIND_SWITCH) return { kind: KIND_SWITCH };
    if (kind !== KIND_LIST || !Array.isArray(raw.monitors)) return null;
    let monitors = [];
    for (let c of raw.monitors)
        if (typeof c === 'string' && c !== '' && !monitors.includes(c)) monitors.push(c);
    if (!monitors.length) return null;
    return { kind: KIND_LIST, mode: RESTORE_MODES.includes(raw.mode) ? raw.mode : null, monitors };
};

// The record after Wallshift turned the slideshow off on these connectors (kind
// 'list'; mode as above, or null), added to the record so far (cleaned, or null).
// The first takeover decides the mode: a later one leaves it as it was, so a mode
// dropped because of the user (below) is not brought back by Wallshift taking a
// monitor again.
var addToRecord = function(old, kind, connectors, mode) {
    if (kind === KIND_SWITCH) return { kind: KIND_SWITCH };
    let rec = old && old.kind === KIND_LIST ? old : null;
    let monitors = rec ? rec.monitors.slice() : [];
    for (let c of connectors) if (!monitors.includes(c)) monitors.push(c);
    return { kind: KIND_LIST, mode: rec ? rec.mode : (RESTORE_MODES.includes(mode) ? mode : null), monitors };
};

// The record after the user turned the slideshow on again on these connectors:
// that is theirs now, so there is nothing of Wallshift's to put back there, and
// their own per-monitor choice means the background mode is left as it is too
// (mode null, and it stays null even if they turn the slideshow off again).
// Null when nothing is left. connectors null drops everything (the 6.6 switch).
var dropFromRecord = function(rec, connectors) {
    if (!rec || rec.kind !== KIND_LIST || !connectors) return null;
    let monitors = rec.monitors.filter(c => !connectors.includes(c));
    return monitors.length ? { kind: KIND_LIST, mode: null, monitors } : null;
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

    // Put the switch back on (Wallshift's removal, Q8). True when it was off and
    // this turned it on; if it is on already (the user did), nothing is done.
    turnOn() {
        if (!this._settings || this.isOn()) return false;
        try {
            this._settings.set_boolean(KEY, true);
            return true;
        } catch (e) {
            Utils.warn('Could not turn Cinnamon\'s slideshow back on: ' + e.message);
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
