#!/usr/bin/python3
"""Keyboard shortcuts in the settings window (0.3.0, #4): a "Keyboard shortcuts"
section on the General page made of Cinnamon's own keybinding rows (the ones
its native settings window uses, collision check included), writing the
shortcut into the applet's settings file; and, with Wallshift on no panel, a
note instead of a crash. HOME is a temp dir, GSettings is in memory and
nothing reaches the running Cinnamon. Runs on Cinnamon 6.6 and 6.8."""
import importlib.util, json, os, shutil, sys, tempfile

APPLET = sys.argv[1]
UUID = 'wallshift@inklikeurine'
SHORTCUTS = ['shortcut-next', 'shortcut-previous', 'shortcut-pause', 'shortcut-swap', 'shortcut-carousel']
fails = 0
def check(cond, msg):
    global fails
    print(('  ok   ' if cond else '  FAIL ') + msg)
    if not cond: fails += 1

home = tempfile.mkdtemp(prefix='wallshift-kb-')
os.environ['HOME'] = home                       # before Cinnamon's modules read Path.home()
os.environ['GSETTINGS_BACKEND'] = 'memory'      # never the user's real panel / keybindings

spec = importlib.util.spec_from_file_location('cfg', os.path.join(APPLET, 'configure.py'))
cfg = importlib.util.module_from_spec(spec); spec.loader.exec_module(cfg)
check(cfg._WIDGETS_ERROR is None, f"Cinnamon's settings widgets import ({cfg._WIDGETS_ERROR})")
check(cfg._WIDGETS.get('keybinding') == 'JSONSettingsKeybinding', "keybinding settings use Cinnamon's keybinding row")

path = cfg._ensure_settings_file(UUID, None)
d = json.load(open(path))
check(all(d[k]['type'] == 'keybinding' and d[k]['value'] == '' for k in SHORTCUTS), 'shortcuts seeded unset')

if os.environ.get('DISPLAY'):
    from gi.repository import Gtk, Gio
    # The keybinding table module the settings widgets really use, found through
    # them: Cinnamon 6.6 imports it as `KeybindingTable`, 6.8 as `bin.KeybindingTable`,
    # and Python keeps those as two separate copies, so a plain import would patch
    # a copy 6.8's widgets never call.
    import JsonSettingsWidgets
    KeybindingTable = sys.modules[JsonSettingsWidgets.Keybinding.__module__].KeybindingTable
    sent = []
    KeybindingTable.KeybindingTable._proxy_send_kb_changed = lambda self, kb: sent.append(kb.key)
    def pump():
        while Gtk.events_pending(): Gtk.main_iteration()
    cfg._SettingsWindow._connect_cinnamon = lambda self: None
    cfg._detect_monitors = lambda: []
    # Cinnamon's table finds an applet's shortcuts through the panel list and the
    # installed metadata.json, as on a real desktop.
    inst = os.path.join(home, '.local/share/cinnamon/applets', UUID)
    os.makedirs(inst)
    shutil.copy(os.path.join(APPLET, 'metadata.json'), inst)
    panel = Gio.Settings(schema_id='org.cinnamon')
    panel.set_strv('enabled-applets', [f'panel1:right:0:{UUID}:12'])

    def shortcut_section(win):
        general = win._stack.get_child_by_name('page-general')
        for section in general.get_children():
            header = section.get_children()[0]
            if any(isinstance(l, Gtk.Label) and l.get_text() == 'Keyboard shortcuts' for l in header.get_children()):
                return section
        return None
    def rows(section):
        found = []
        def walk(w):
            if hasattr(w, 'kb_table') and hasattr(w, 'buttons'):
                found.append(w); return
            if isinstance(w, Gtk.Container):
                for c in w.get_children(): walk(c)
        walk(section)
        return found
    def texts(section):
        out = []
        def walk(w):
            if isinstance(w, Gtk.Label): out.append(w.get_text())
            if isinstance(w, Gtk.Container):
                for c in w.get_children(): walk(c)
        walk(section)
        return out

    print('window, Wallshift on a panel')
    win = cfg._SettingsWindow(UUID, None)
    pump()
    section = shortcut_section(win)
    check(section is not None, '"Keyboard shortcuts" section on the General page')
    kb = rows(section) if section else []
    check([r.key for r in kb] == SHORTCUTS, f'one Cinnamon keybinding row per shortcut: {[r.key for r in kb]}')
    check(all(r.keybinding is not None for r in kb), "each row is linked to Cinnamon's keybinding table")
    labels = [r.kb_label for r in kb]
    check(labels[0] == 'Next wallpaper' and labels[-1] == 'Show or hide the carousel', f'labels from the schema: {labels}')

    nxt = kb[0]
    nxt.on_kb_changed(nxt.buttons[0], '<Super><Alt><Shift>F11', 'Super+Alt+Shift+F11')
    check(json.load(open(path))['shortcut-next']['value'] == '<Super><Alt><Shift>F11', 'a new shortcut is written to the settings file')
    check(sent == ['shortcut-next'], 'and announced to Cinnamon (stubbed here)')
    nxt.on_kb_cleared(nxt.buttons[0])
    check(json.load(open(path))['shortcut-next']['value'] in ('', '::'), 'clearing it leaves no shortcut')
    win._win.destroy(); pump()

    print('window, Wallshift on no panel')
    KeybindingTable.instance = None            # the table is per process: read the panel list again
    panel.set_strv('enabled-applets', [])
    win = cfg._SettingsWindow(UUID, None)
    pump()
    section = shortcut_section(win)
    check(section is not None and rows(section) == [], 'no shortcut rows, and no crash')
    check(section is not None and any('Add Wallshift to a panel' in t for t in texts(section)), 'a note says why')
    check(win._stack.get_child_by_name('page-general') is not None, 'the rest of the window is built')
    win._win.destroy(); pump()
else:
    print('window checks: skipped (no DISPLAY)')

print(('PASSED' if fails == 0 else 'FAILED') + f' ({fails} failures)')
sys.exit(1 if fails else 0)
