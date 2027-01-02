// Slideshow.js — Cinnamon's own slideshow, and Wallshift keeping out of its way (Q7).
//
// Someone who adds Wallshift wants Wallshift to rotate the wallpaper, and both
// running means pictures flicking between the two. So on the monitors Wallshift
// rotates ("managed" monitors), Cinnamon's slideshow is turned off, in the same
// write as Wallshift's first pictures, with a one-time notice. If the user turns
// it back on, Wallshift does not fight: it pauses those monitors and says why.
// Resuming a monitor in Wallshift turns the slideshow off there again.
//
// The slideshow is a switch on each monitor's entry in Cinnamon's wallpaper list;
// BackgroundList.js does the turning off and the watching.
//
// When Wallshift is removed for good it puts back what it switched off, and only
// that (Q8): the record of it is kept here too. applet.js acts on all of this.
//
// Which monitors are managed, the one-time notice texts and the record of what
// was switched off are here.

const Extension = imports.ui.extension;
const Me = Extension.getCurrentExtension();
const Utils = Me.imports.modules.Utils;
const _ = Utils._;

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
// names: the display names of the monitors.

var turnedOffText = function(names) {
    return _('Wallshift turned off Cinnamon\u2019s slideshow on %s. Removing Wallshift turns it back on.').replace('%s', names.join(', '));
};

var pausedText = function(names) {
    return Utils.ngettext(
        'Cinnamon\u2019s slideshow is on for %s, so Wallshift paused that monitor. Resume it in the Wallshift menu.',
        'Cinnamon\u2019s slideshow is on for %s, so Wallshift paused those monitors. Resume them in the Wallshift menu.',
        names.length).replace('%s', names.join(', '));
};

// ── What Wallshift switched off, for when it is removed (Q8) ───────────────────
//
// A small record, kept in Wallshift's own saved data from the moment of takeover:
//   { kind: 'list', mode: 'mirror' | 'spanned' | null, monitors: ['DP-1', ...] }
// monitors: the connectors whose slideshow switch Wallshift turned off. mode is
// the background mode the user had, when the same change had to put Cinnamon in
// "independent" (one entry per monitor); null when it was independent already.
// The slideshow's folder, delay and order stay in Cinnamon's own entries, so they
// are not copied. A record of any other kind is of no use and is ignored.

var KIND_LIST = 'list';
var RESTORE_MODES = ['mirror', 'spanned'];

// What was read back from the saved data, made safe: a record with nothing odd
// in it, or null (then nothing is restored, quietly).
var cleanRecord = function(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.kind !== KIND_LIST) return null;
    if (!Array.isArray(raw.monitors)) return null;
    let monitors = [];
    for (let c of raw.monitors)
        if (typeof c === 'string' && c !== '' && !monitors.includes(c)) monitors.push(c);
    if (!monitors.length) return null;
    return { kind: KIND_LIST, mode: RESTORE_MODES.includes(raw.mode) ? raw.mode : null, monitors };
};

// The record after Wallshift turned the slideshow off on these connectors (mode
// as above, or null), added to the record so far (cleaned, or null).
// The first takeover decides the mode: a later one leaves it as it was, so a mode
// dropped because of the user (below) is not brought back by Wallshift taking a
// monitor again.
var addToRecord = function(old, connectors, mode) {
    let monitors = old ? old.monitors.slice() : [];
    for (let c of connectors) if (!monitors.includes(c)) monitors.push(c);
    return { kind: KIND_LIST, mode: old ? old.mode : (RESTORE_MODES.includes(mode) ? mode : null), monitors };
};

// The record after the user turned the slideshow on again on these connectors:
// that is theirs now, so there is nothing of Wallshift's to put back there, and
// their own per-monitor choice means the background mode is left as it is too
// (mode null, and it stays null even if they turn the slideshow off again).
// Null when nothing is left.
var dropFromRecord = function(rec, connectors) {
    if (!rec) return null;
    let monitors = rec.monitors.filter(c => !connectors.includes(c));
    return monitors.length ? { kind: KIND_LIST, mode: null, monitors } : null;
};
