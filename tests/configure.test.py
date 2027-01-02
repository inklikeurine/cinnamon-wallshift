#!/usr/bin/python3
"""configure.py (0.2.0, built from Cinnamon's settings widgets): settings-file
resolution and seeding, URI normalisation, monitor-config writes, launch
arguments, and — with a display — the window itself: Cinnamon's layout, the
schema-built General page, the one-row interval, Sync greying, live monitor
tabs, ☰ actions. HOME is a temp dir; the DBus side is stubbed out so nothing
reaches the running Cinnamon."""
import importlib.util, json, os, sys, tempfile

APPLET = sys.argv[1]
UUID = 'wallshift@inklikeurine'
fails = 0
def check(cond, msg):
    global fails
    print(('  ok   ' if cond else '  FAIL ') + msg)
    if not cond: fails += 1

home = tempfile.mkdtemp(prefix='wallshift-cfg-')
os.environ['HOME'] = home

spec = importlib.util.spec_from_file_location('cfg', os.path.join(APPLET, 'configure.py'))
cfg = importlib.util.module_from_spec(spec); spec.loader.exec_module(cfg)
check(cfg._WIDGETS_ERROR is None, f"Cinnamon's settings widgets import ({cfg._WIDGETS_ERROR})")

print('settings path')
check(cfg._is_multi_instance() is False, 'max-instances 1 → single instance')
check(cfg._instance_key(UUID, 74) == UUID, 'instance key is the uuid')
path = cfg._settings_path(UUID, 74)
check(path == f'{home}/.config/cinnamon/spices/{UUID}/{UUID}.json', 'new-style path')
os.makedirs(f'{home}/.cinnamon/configs/{UUID}', exist_ok=True)
open(f'{home}/.cinnamon/configs/{UUID}/{UUID}.json', 'w').write('{}')
check(cfg._settings_path(UUID, 74).startswith(f'{home}/.cinnamon/configs/'), 'legacy path honoured when new file absent')
os.remove(f'{home}/.cinnamon/configs/{UUID}/{UUID}.json')

print('_ensure_settings_file')
check(cfg._ensure_settings_file(UUID, 74) == path, 'returns the settings path')
d = json.load(open(path))
check(d['interval-minutes']['value'] == 5 and d['favorites-folder']['type'] == 'filechooser', 'seeded from the schema')
del d['carousel-edge']; d['interval-minutes']['value'] = 9; d['__md5__'] = 'abc'
json.dump(d, open(path, 'w'))
cfg._ensure_settings_file(UUID, 74)
d = json.load(open(path))
check(d['carousel-edge']['value'] == 'bottom', 'a key missing from the file is added with its default')
check(d['interval-minutes']['value'] == 9 and d['__md5__'] == 'abc', 'existing values kept')

print('_to_path')
for raw, want in [
    ('file:///home/u/Wallpaper%20Favorites', '/home/u/Wallpaper Favorites'),
    ('file:///home/u/plain', '/home/u/plain'),
    ('/home/u/plain', '/home/u/plain'),
    ('~/Pics', f'{home}/Pics'),
    ('', ''), (None, ''),
]:
    check(cfg._to_path(raw) == want, f'{raw!r} → {want!r}')

print('monitor-config.json')
check(cfg._load_monitor_config() == {'monitors': {}}, 'missing → empty')
os.makedirs(os.path.dirname(cfg._monitor_config_path()), exist_ok=True)
open(cfg._monitor_config_path(), 'w').write('{{{ corrupt')
check(cfg._load_monitor_config() == {'monitors': {}}, 'corrupt → empty')
open(cfg._monitor_config_path(), 'w').write('[1, 2]')
check(cfg._load_monitor_config() == {'monitors': {}}, 'wrong shape → empty')
os.remove(cfg._monitor_config_path())

print('shared samples (0.2.3): the same answers as modules/MonitorConfig.js')
FIX = os.path.join(sys.argv[2], 'fixtures')
edid = json.load(open(os.path.join(FIX, 'edid', 'expected.json')))
for name, want in edid['names'].items():
    data = open(os.path.join(FIX, 'edid', name), 'rb').read()
    check(cfg._parse_edid_monitor_name(data) == want, f'EDID {name} → {want!r}')
for connector, want in edid['candidates'].items():
    check(cfg._edid_candidates(connector) == want, f'candidates {connector} → {want}')
for case in json.load(open(os.path.join(FIX, 'monitor-config', 'cases.json')))['cases']:
    if case['text'] is None:
        if os.path.exists(cfg._monitor_config_path()):
            os.remove(cfg._monitor_config_path())
        parsed = cfg._load_monitor_config()
    else:
        parsed = cfg._parse_monitor_config(case['text'])
    check(parsed == case['config'], f"config: {case['name']}")
    for mon, want in case['overrides'].items():
        check(cfg._monitor_overrides(parsed, mon) == want, f"overrides: {case['name']} / {mon}")

print('schema (labels come from settings-schema.json now)')
schema = json.load(open(os.path.join(APPLET, 'settings-schema.json')))
check(schema['layout']['page-general']['sections'][0] == 'section-folders', 'Folders first (S1)')
for key, label in (('global-folder', 'Wallpaper folder'), ('interval-minutes', 'Change every'),
                   ('sync-mode', 'Same image on all monitors'), ('detection-interval-minutes', 'Every')):
    check(schema[key]['description'] == label, f'{key}: "{label}"')
check(schema['detection-interval-minutes'].get('dependency') == 'detection-poll-enabled', 're-check interval depends on the switch (S7)')

if os.environ.get('DISPLAY'):
    # a folder dialog saves its size and view settings: not into the real ones
    os.environ['GSETTINGS_BACKEND'] = 'memory'
    from gi.repository import Gtk, GLib
    def pump(ms=0):
        if ms:
            loop = GLib.MainLoop(); GLib.timeout_add(ms, lambda: loop.quit() or False); loop.run()
        while Gtk.events_pending(): Gtk.main_iteration()
    def file_value(key):
        return json.load(open(path))[key]['value']

    cfg._SettingsWindow._connect_cinnamon = lambda self: None   # never talk to the real Cinnamon
    fake = [{'name': 'Test Monitor', 'connector': 'TEST-1', 'index': 0}]
    cfg._detect_monitors = lambda: list(fake)

    print('window (display available)')
    win = cfg._SettingsWindow(UUID, '74')
    pump()
    check(type(win._win).__name__ == 'GtkWindow' and win._win.__gtype__.name == 'XAppGtkWindow', 'XApp.GtkWindow, as Cinnamon')
    check(win._win.get_title() == 'Wallshift', 'title is the applet name')
    toolbar = win._win.get_child().get_children()[0]
    check(toolbar.get_style_context().has_class('primary-toolbar'), 'primary toolbar')
    check(win._switcher.get_stack() is win._stack, 'page switcher in the toolbar')
    names = [win._stack.child_get_property(c, 'name') for c in win._stack.get_children()]
    check(names == ['page-general', 'monitor-TEST-1'], f'pages: {names}')
    check(win._stack.get_visible_child_name() == 'page-general', 'opens on General')
    check(win._stack.child_get_property(win._monitor_pages['TEST-1'], 'title') == 'Test Monitor (TEST-1)', 'monitor tab title')

    general = win._stack.get_child_by_name('page-general')
    titles = []
    for section in general.get_children():
        header = section.get_children()[0]
        titles += [l.get_text() for l in header.get_children() if isinstance(l, Gtk.Label)]
    # the whole list: the one check that pins the General page's sections, in order
    check(titles == ['Folders', 'Rotation', 'Carousel', 'Monitors', 'Keyboard shortcuts'], f'sections: {titles}')
    kinds = set()
    def walk(w):
        kinds.add(type(w).__name__)
        if isinstance(w, Gtk.Container):
            for c in w.get_children(): walk(c)
    walk(general)
    check({'NewClass', 'IntervalRow', 'SettingsRevealer', 'JSONSettingsRevealer', 'Button'} <= kinds,
          'built from Cinnamon widgets (JSON rows, revealers, button row)')

    print('interval row (S2) and its note')
    row = win._interval
    check(len(row.spins) == 2, 'minutes and seconds on one row')
    row.spins['interval-minutes'].set_value(0); row.spins['interval-seconds'].set_value(5)
    pump()
    check(win._interval_note.get_reveal_child(), 'under 10 s: the minimum note shows')
    check(file_value('interval-minutes') == 9, 'nothing saved while still changing (300 ms, as Cinnamon)')
    pump(450)
    check(file_value('interval-minutes') == 0 and file_value('interval-seconds') == 5, 'saved after the pause')
    row.spins['interval-seconds'].set_value(30); pump()
    check(not win._interval_note.get_reveal_child(), '10 s or more: note hidden')

    print('dependencies and Sync')
    reveal = [w for w in general.get_children()[3].frame.get_child().get_children() if isinstance(w, Gtk.Revealer)]
    win._settings.set_value('detection-poll-enabled', False); pump()
    check(reveal and not reveal[0].get_reveal_child(), 're-check off hides its interval row')
    win._settings.set_value('detection-poll-enabled', True); pump()
    check(reveal[0].get_reveal_child(), 're-check on shows it')
    folder, note, _show, _c = win._folder_rows[0]
    win._settings.set_value('sync-mode', True); pump()
    check(not folder.get_sensitive() and 'Sync mode' in note.get_text(), 'Sync greys monitor folders with a note (S4)')
    win._settings.set_value('sync-mode', False); pump()
    check(folder.get_sensitive() and note.get_text() == 'Uses the default folder', 'Sync off: back, default-folder note')

    print('per-monitor rows')
    win._set_monitor('TEST-1', 'folder', '/w'); win._set_monitor('TEST-1', 'scaling', 'fit')
    win._clear_monitor('TEST-1', 'folder')
    check(json.load(open(cfg._monitor_config_path()))['monitors']['TEST-1'] == {'scaling': 'fit'}, 'clear drops only the folder (S3)')

    print('the folder button after clearing (#48)')
    picks = os.path.join(home, 'Pictures')
    for name in ('first', 'second', 'third', 'at-open'):
        os.makedirs(os.path.join(picks, name), exist_ok=True)
    def find(widget, kind):
        """The widgets of a type under widget, GTK's internal ones included."""
        found = [widget] if isinstance(widget, kind) else []
        if isinstance(widget, Gtk.Container):
            inner = []; widget.forall(inner.append)
            for child in inner: found += find(child, kind)
        return found
    def row_parts():
        box = folder.content_widget.get_parent()
        return box.get_children()
    def on_screen():
        """What the folder button draws. It holds a button and a combo box and
        maps only one of them, so hidden labels must not count."""
        button = row_parts()[0]
        texts = [l.get_text() for l in find(button, Gtk.Label) if l.get_mapped()]
        for view in find(button, Gtk.CellView):
            if view.get_mapped():
                texts.append(view.get_model()[view.get_displayed_row()][1])
        return texts
    def saved():
        return json.load(open(cfg._monitor_config_path()))['monitors'].get('TEST-1', {}).get('folder')
    def open_dialog():
        # as a person does: open the drop-down, choose "Other…" (row type 8), close it
        combo = find(row_parts()[0], Gtk.ComboBox)[0]
        combo.popup(); pump(300)
        combo.set_active(next(i for i, r in enumerate(combo.get_model()) if r[2] == '\x08'))
        combo.popdown(); pump(500)
        return next(w for w in Gtk.Window.list_toplevels()
                    if isinstance(w, Gtk.FileChooserDialog) and w.get_visible())
    def pick(name):
        dialog = open_dialog()
        dialog.set_current_folder(picks); pump(300)
        dialog.select_filename(os.path.join(picks, name)); pump(300)
        dialog.response(Gtk.ResponseType.ACCEPT); pump(500)
    def cancel():
        dialog = open_dialog()
        dialog.set_current_folder(picks); pump(300)
        dialog.response(Gtk.ResponseType.CANCEL); pump(500)
    def check_picked(name, when):
        check(saved() == os.path.join(picks, name) and on_screen() == [name]
              and row_parts()[1].get_sensitive() and not note.get_visible(),
              f'{when}: "{name}" saved and on the button {on_screen()}')
    def check_cleared(when):
        check(on_screen() == ['(None)'], f'{when}: the button on screen says "(None)" {on_screen()}')
        check(saved() is None and not row_parts()[1].get_sensitive()
              and note.get_visible() and note.get_text() == 'Uses the default folder',
              f'{when}: setting removed, clear button grey, default-folder note')
    def open_window():
        w = cfg._SettingsWindow(UUID, '74')
        w.present(); pump(300)
        w._stack.set_visible_child_name('monitor-TEST-1'); pump(500)
        return (w,) + w._folder_rows[0][:2]
    main_win = win

    win._set_monitor('TEST-1', 'folder', os.path.join(picks, 'at-open'))
    win, folder, note = open_window()
    check(on_screen() == ['at-open'], f'set before the window opened: shown {on_screen()}')
    def looks():
        b, clear = row_parts()
        a = b.get_allocation()
        return (len(row_parts()), b.get_action(), a.width, a.height, b.get_tooltip_text(),
                b.get_accessible().get_name(), b.get_valign(), b.get_width_chars())
    before = looks()
    row_parts()[1].grab_focus(); row_parts()[1].clicked(); pump(500)
    check_cleared('set before the window opened, then cleared')
    check(looks() == before, f'the button keeps its place, size and names {looks()} (was {before})')
    # the greyed clear button drops the focus, as before; Shift+Tab takes it up again
    win._win.emit('move-focus', Gtk.DirectionType.TAB_BACKWARD); pump()
    focus = win._win.get_focus()
    check(focus is not None and focus.is_ancestor(row_parts()[0]), 'Shift+Tab then reaches the folder button')
    cancel()
    check_cleared('dialog opened and cancelled after clearing')
    pick('first')
    check_picked('first', 'picked after clearing')
    row_parts()[1].clicked(); pump(500)
    check_cleared('a folder picked in this window, then cleared')
    pick('second')
    check_picked('second', 'picked again')
    row_parts()[1].clicked(); pump(500)
    check_cleared('cleared again')
    pick('third')
    check_picked('third', 'picked after clearing twice')
    row_parts()[1].clicked(); pump(500)
    win._win.destroy(); pump(300)
    win = main_win
    folder, note = win._folder_rows[0][:2]

    print('hand-edited odd entries (0.2.3)')
    win._mon_cfg['monitors']['TEST-ODD'] = 7
    page = win._monitor_page({'name': 'Odd', 'connector': 'TEST-ODD', 'index': 9})
    check(page is not None, 'a non-object monitor entry still builds its page')
    win._set_monitor('TEST-ODD', 'scaling', 'fit')
    check(json.load(open(cfg._monitor_config_path()))['monitors']['TEST-ODD'] == {'scaling': 'fit'}, 'and writing replaces it')
    win._folder_rows.pop()

    print('a tab opens at the top (#47)')
    win._scw.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)   # as on a screen too low for General
    win._win.resize(800, 300); pump(300)
    scroll = win._scw.get_vadjustment()
    tabs = {b.get_child().get_text() if isinstance(b.get_child(), Gtk.Label) else '': b
            for b in win._switcher.get_children()}
    for tab in ('Test Monitor (TEST-1)', 'General'):
        scroll.set_value(scroll.get_upper()); pump()
        scrolled = scroll.get_value()
        tabs[tab].clicked(); pump(500)   # past the slide between pages
        check(scrolled > 0 and scroll.get_value() == 0, f'{tab}: opens at the top (was {scrolled:.0f} down, now {scroll.get_value():.0f})')

    print('live monitor tabs')
    win._stack.set_visible_child_name('monitor-TEST-1')
    fake.append({'name': 'TEST-2', 'connector': 'TEST-2', 'index': 1})
    win._sync_monitor_pages(); pump()
    names = [win._stack.child_get_property(c, 'name') for c in win._stack.get_children()]
    check(names == ['page-general', 'monitor-TEST-1', 'monitor-TEST-2'], 'plugged in: tab added after the others')
    check(win._stack.child_get_property(win._monitor_pages['TEST-2'], 'title') == 'TEST-2', 'no EDID name: connector only')
    del fake[0]
    win._sync_monitor_pages(); pump()
    names = [win._stack.child_get_property(c, 'name') for c in win._stack.get_children()]
    check(names == ['page-general', 'monitor-TEST-2'], 'unplugged: its tab removed')
    check(win._stack.get_visible_child_name() == 'page-general', 'the open tab was removed: General shown')
    check([r[3] for r in win._folder_rows] == ['TEST-2'], 'its folder row forgotten')

    print('☰ menu: reset to defaults, and close')
    win._reset(); pump()
    check(file_value('interval-minutes') == 5 and row.spins['interval-minutes'].get_value() == 5, 'reset: file and row back to defaults')
    row.spins['interval-minutes'].set_value(12)
    win._win.destroy(); pump()
    check(file_value('interval-minutes') == 12, 'a pending change is saved when the window closes')
else:
    print('window checks: skipped (no DISPLAY)')

print('launch arguments (0.0.4 B6)')
check(cfg._parse_args(['configure.py', UUID, '74']) == (UUID, '74'), 'applet Configure item: uuid + instance id')
check(cfg._parse_args(['configure.py']) == (UUID, None), 'System Settings: no arguments → uuid from metadata.json')
check(cfg._instance_key(*cfg._parse_args(['configure.py'])) == UUID, 'no-argument launch writes the same settings file')
meta = json.load(open(os.path.join(APPLET, 'metadata.json')))
app = os.path.join(APPLET, meta.get('external-configuration-app', ''))
check(meta.get('external-configuration-app') == 'configure.py', 'metadata names configure.py as the settings app')
check(os.access(app, os.X_OK), 'configure.py is executable (System Settings runs it directly)')
check(open(app).readline().strip() == '#!/usr/bin/python3', 'shebang is /usr/bin/python3')

print(('PASSED' if fails == 0 else 'FAILED') + f' ({fails} failures)')
sys.exit(1 if fails else 0)
