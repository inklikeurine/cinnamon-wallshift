// Actions.js — every command Wallshift offers, by name.
//
// The panel menu, the carousel buttons, panel scroll / middle-click (and, from
// 0.3.0, keyboard shortcuts) all run commands through applet._runAction(id, …),
// so each command is defined once. An entry holds:
//   label()      the menu text (a function so _() runs after gettext is bound)
//   icon         symbolic icon name for the menu row
//   perMonitor   true when the command acts on one monitor (run gets its name)
//   closesMenu   true when choosing the menu row closes the menu first
//   picture      true when it changes its monitor's picture; not run where that
//                is not allowed (applet._pictureActions)
//   file         true when it acts on the file its monitor shows; not run unless
//                that is the recorded one (applet._fileActions)
//   steps        true for Next / Previous: not run when a slideshow has every
//                monitor (applet._slideshowHasAll)
//   run(applet, monitorName, value)
//                value is the new state for switch rows (pause, carousel) and
//                undefined when the command should toggle.

const Extension = imports.ui.extension;
const Me = Extension.getCurrentExtension();
const Utils = Me.imports.modules.Utils;
const _ = Utils._;

function currentImage(applet, monitorName) {
    let rec = applet._stateManager.getMonitorRecord(monitorName);
    return rec ? rec.currentImage : null;
}

var ACTIONS = {
    'next': {
        label: () => _('Next Wallpaper'), icon: 'go-next-symbolic', steps: true,
        run: a => a._navigateNext(),
    },
    'previous': {
        label: () => _('Previous Wallpaper'), icon: 'go-previous-symbolic', steps: true,
        run: a => a._navigatePrevious(),
    },
    'pause': {
        label: () => _('Pause Rotation'), icon: 'media-playback-pause-symbolic',
        run: (a, _m, value) => a._onPauseToggled(value === undefined ? !a._pauseShown() : !!value),
    },
    'swap': {
        label: () => _('Swap Images'), icon: 'object-flip-horizontal-symbolic', closesMenu: true,
        run: a => a._swapImages(),
    },
    'refresh-monitors': {
        label: () => _('Refresh Monitors'), icon: 'view-refresh-symbolic', closesMenu: true,
        run: a => a._refreshMonitors(),
    },
    'open-folder': {
        label: () => _('Open Image Folder'), icon: 'folder-open-symbolic',
        run: a => a._openCurrentFolder(),
    },
    'carousel': {
        label: () => _('Carousel'), icon: 'view-grid-symbolic', perMonitor: true, closesMenu: true,
        run: (a, m, value) => {
            let cm = a._carouselManager;
            if (!cm) return;
            let open = value === undefined ? !cm.isOpen(m) : !!value;
            if (!open) { cm.closeCarousel(m); return; }
            let mon = a._monitorManager.getMonitors().find(x => x.name === m);
            if (mon && a._pictureActions(m)) cm.openCarousel(mon);
        },
    },
    'monitor-next': {
        label: () => _('Next Image'), icon: 'go-next-symbolic', perMonitor: true, closesMenu: true, picture: true,
        run: (a, m) => a._changeMonitorWallpaper(m),
    },
    'monitor-previous': {
        label: () => _('Previous Image'), icon: 'go-previous-symbolic', perMonitor: true, closesMenu: true, picture: true,
        run: (a, m) => a._navigateMonitorPrevious(m),
    },
    'monitor-pause': {
        label: () => _('Pause Rotation'), icon: 'media-playback-pause-symbolic', perMonitor: true,
        run: (a, m, value) => {
            let pause = value === undefined ? !a._stateManager.isMonitorPaused(m) : !!value;
            a._stateManager.setMonitorPaused(m, pause);
            a._updateTooltip();
            if (!pause) a._onMonitorResumed(m);   // a Cinnamon slideshow there goes off again
        },
    },
    'favorite': {
        label: () => _('Favorite This Image'), icon: 'non-starred-symbolic', perMonitor: true, closesMenu: true, file: true,
        run: (a, m) => a._toggleFavorite(m),
    },
    'trash': {
        label: () => _('Trash This Image'), icon: 'user-trash-symbolic', perMonitor: true, closesMenu: true, file: true,
        run: (a, m) => a._trashMonitorImage(m),
    },
    'open-viewer': {
        label: () => _('Open in Image Viewer'), icon: 'image-x-generic-symbolic', perMonitor: true, closesMenu: true, file: true,
        run: (a, m) => a._openImageInViewer(currentImage(a, m)),
    },
};

// Keyboard shortcuts (0.3.0): one keybinding setting per command, all unset by
// default. A shortcut runs the same named command as its menu row.
//   key        the settings-schema.json key holding the accelerator(s)
//   action     the ACTIONS id it runs
//   monitor    'pointer': a per-monitor command, run for the monitor under the
//              mouse pointer (a key press has no monitor of its own)
//   composes   the command changes the wallpaper; ignored while one is being
//              built, so a held-down key cannot pile up changes
var SHORTCUTS = [
    { key: 'shortcut-next',     action: 'next',     composes: true },
    { key: 'shortcut-previous', action: 'previous', composes: true },
    { key: 'shortcut-pause',    action: 'pause' },
    { key: 'shortcut-swap',     action: 'swap',     composes: true },
    { key: 'shortcut-carousel', action: 'carousel', monitor: 'pointer' },
];

// Run a command. Unknown ids and per-monitor commands without a monitor are
// logged and ignored, never thrown: a stale shortcut must not break the applet.
var run = function(applet, id, monitorName, value) {
    let action = ACTIONS[id];
    if (!action) { Utils.warn('Unknown action "' + id + '"'); return false; }
    if (action.perMonitor && !monitorName) { Utils.warn('Action "' + id + '" needs a monitor'); return false; }
    if (action.picture && !applet._pictureActions(monitorName)) return false;
    if (action.file && !applet._fileActions(monitorName)) return false;
    if (action.steps && applet._slideshowHasAll()) return false;
    action.run(applet, monitorName, value);
    return true;
};
