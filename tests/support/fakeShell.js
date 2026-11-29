// A stand-in for the parts of Cinnamon's shell the carousel draws with (St,
// Clutter, Cogl, Tweener, Tooltips, Main.layoutManager, global.display), so
// modules/CarouselManager.js can run headless under cjs. Every actor made is
// tracked until destroyed, every signal connection until disconnected, so a
// suite can check that closing a carousel leaves nothing behind.
// Load with: imports.searchPath.unshift(ARGV[2] + '/support'); const S = imports.fakeShell;
// (GJS importer: only top-level var / function are exported.)

var alive = new Set();       // actors created and not yet destroyed
var chrome = new Set();      // actors added with Main.layoutManager.addChrome
var tweens = 0;

// One signal table per object, as GObject's.
class Signals {
    constructor() { this._handlers = new Map(); this._next = 1; }
    connect(sig, cb) { let id = this._next++; this._handlers.set(id, [sig, cb]); return id; }
    disconnect(id) { if (!this._handlers.delete(id)) throw new Error('no handler ' + id); }
    emit(sig, ...args) {
        for (let [s, cb] of [...this._handlers.values()]) if (s === sig) cb(this, ...args);
    }
    get handlerCount() { return this._handlers.size; }
}

var Actor = class extends Signals {
    constructor(props) {
        super();
        this.children = [];
        this.parent = null;
        this.visible = true;
        this.opacity = 255;
        this.reactive = false;
        this.destroyed = false;
        this.x = 0; this.y = 0; this.width = 0; this.height = 0;
        this.natW = 100; this.natH = 36;
        let child = props && props.child;
        Object.assign(this, props || {});
        if (child) { this.child = null; this.set_child(child); }
        alive.add(this);
    }
    add_child(c) { if (c.parent) c.parent.remove_child(c); c.parent = this; this.children.push(c); }
    add_actor(c) { this.add_child(c); }
    insert_child_below(c, _sibling) { if (c.parent) c.parent.remove_child(c); c.parent = this; this.children.unshift(c); }
    remove_child(c) { this.children = this.children.filter(x => x !== c); c.parent = null; }
    get_children() { return this.children.slice(); }
    destroy_all_children() { for (let c of this.children.slice()) c.destroy(); }
    set_child(c) { if (this.child) this.child.destroy(); this.child = c; if (c) this.add_child(c); }
    destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        for (let c of this.children.slice()) c.destroy();
        if (this.parent) this.parent.remove_child(this);
        this.emit('destroy');
        this._handlers.clear();
        alive.delete(this);
    }
    set_position(x, y) { this.x = x; this.y = y; }
    set_size(w, h) { this.width = w; this.height = h; }
    set_style(s) { this.style = s; }
    add_style_class_name(c) { this.style_class = (this.style_class || '') + ' ' + c; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    get_preferred_width() { return [0, this.natW]; }
    get_preferred_height() { return [0, this.natH]; }
    set_content(c) { this.content = c; }
    set_policy() {}
};

// A scroll adjustment: setting value emits notify::value, as a GObject property.
var Adjustment = class extends Signals {
    constructor() { super(); this._value = 0; this._upper = 0; this.page_size = 0; }
    get value() { return this._value; }
    set value(v) { this._value = v; this.emit('notify::value'); }
    get upper() { return this._upper; }
    set upper(v) { this._upper = v; this.emit('notify::upper'); }
};

var ScrollView = class extends Actor {
    constructor(props) {
        super(props);
        this.hscroll = { adjustment: new Adjustment() };
        this.vscroll = { adjustment: new Adjustment() };
    }
};

var Label = class extends Actor {
    constructor(props) { super(props); this.clutter_text = {}; }
    set_text(t) { this.text = t; }
};

var Button = class extends Actor {
    constructor(props) { super(props); this.hover = false; }
    click() { this.emit('clicked'); }
};

var St = {
    Widget: Actor, BoxLayout: Actor, Bin: Actor, Icon: Actor, Button, Label, ScrollView,
    PolicyType: { NEVER: 0, AUTOMATIC: 1 },
    IconType: { SYMBOLIC: 1, FULLCOLOR: 0 },
    ThemeContext: { get_for_stage: () => themeContext },
};
var themeContext = new Signals();

var Clutter = {
    Actor,
    Image: class { set_data(pixels, format, w, h, stride) { this.data = { format, w, h, stride, bytes: pixels.length }; } },
    ActorAlign: { CENTER: 2 },
    ScrollDirection: { UP: 0, DOWN: 1, LEFT: 2, RIGHT: 3 },
    EVENT_STOP: true, EVENT_PROPAGATE: false,
};
var Cogl = { PixelFormat: { RGB_888: 1, RGBA_8888: 2 } };
var Pango = { EllipsizeMode: { END: 3 } };

// Tweens finish at once: the end values are set and onComplete runs.
var Tweener = {
    addTween(actor, params) {
        tweens++;
        for (let [k, v] of Object.entries(params))
            if (!['time', 'transition', 'onComplete'].includes(k)) actor[k] = v;
        if (params.onComplete) params.onComplete();
    },
    removeTweens() {},
};

var Tooltips = {
    Tooltip: class { constructor(actor, text) { this.actor = actor; this.text = text; } set_text(t) { this.text = t; } },
};

var monitors = [{ x: 0, y: 0, width: 1920, height: 1080 }];
var Main = {
    layoutManager: {
        get monitors() { return monitors; },
        primaryIndex: 0,
        addChrome(actor) { chrome.add(actor); },
        removeChrome(actor) { if (!chrome.delete(actor)) throw new Error('removeChrome of an actor never added'); },
    },
    panelManager: { getPanelsInMonitor: () => [] },
};

// global.display / global.stage for the carousel (added to the harness's global).
function installGlobal() {
    globalThis.global.display = {
        get_monitor_work_area: i => ({ x: monitors[i].x, y: monitors[i].y, width: monitors[i].width, height: monitors[i].height }),
    };
    globalThis.global.stage = {};
}

// Evaluates modules/<name>.js with the fake shell as `imports`, exporting its
// top-level names the way Cinnamon's loader does. Other modules it require()s
// load for real (they use only GLib / Gio).
function loadModule(T, appletDir, name) {
    installGlobal();
    const realRequire = T.makeRequire(appletDir);
    const fakeImports = {
        gi: new Proxy({}, { get: (_t, k) => ({ St, Clutter, Cogl, Pango })[k] || imports.gi[k] }),
        ui: { tweener: Tweener, main: Main, tooltips: Tooltips },
        gettext: imports.gettext,
        byteArray: imports.byteArray,
    };
    const src = T.readFile(appletDir + '/modules/' + name + '.js');
    const names = [];
    for (const m of src.matchAll(/^(?:var|function|class)\s+([A-Za-z0-9_$]+)/gm)) names.push(m[1]);
    return new Function('require', 'imports', "'use strict';" + src + '\n;return {' + names.join(',') + '};')(realRequire, fakeImports);
}

// Count the GLib sources a block of code leaves pending: wraps idle_add /
// timeout_add / source_remove and the source's own return value.
function trackSources(GLib) {
    const pending = new Set();
    const real = { idle: GLib.idle_add, timeout: GLib.timeout_add, remove: GLib.source_remove };
    const wrap = (add, prio, a, b) => {
        let id = 0;
        let fn = b === undefined ? a : b;
        let cb = () => { let r = fn(); if (r !== true) pending.delete(id); return r; };
        id = b === undefined ? add(prio, cb) : add(prio, a, cb);
        pending.add(id);
        return id;
    };
    GLib.idle_add = (prio, fn) => wrap(real.idle, prio, fn);
    GLib.timeout_add = (prio, ms, fn) => wrap(real.timeout, prio, ms, fn);
    GLib.source_remove = id => { pending.delete(id); return real.remove(id); };
    return {
        pending,
        restore() { GLib.idle_add = real.idle; GLib.timeout_add = real.timeout; GLib.source_remove = real.remove; },
    };
}
