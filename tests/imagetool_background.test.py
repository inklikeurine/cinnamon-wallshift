#!/usr/bin/python3
"""imagetool.py thumbs --background (0.3.0): thumbnails made ahead of time run
at low CPU priority (os.nice), so they stay out of the way; without the flag
nothing changes, and any other extra argument is refused."""
import importlib.util, io, json, os, sys, tempfile, contextlib

import gi
gi.require_version('GdkPixbuf', '2.0')
from gi.repository import GdkPixbuf

APPLET = sys.argv[1]
fails = 0
def check(cond, msg):
    global fails
    print(('  ok   ' if cond else '  FAIL ') + msg)
    if not cond: fails += 1

spec = importlib.util.spec_from_file_location('imagetool', os.path.join(APPLET, 'imagetool.py'))
it = importlib.util.module_from_spec(spec); spec.loader.exec_module(it)
tmp = tempfile.mkdtemp(prefix='wallshift-bg-')
src = os.path.join(tmp, 'a.jpg')
pb = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, False, 8, 320, 200); pb.fill(0x4488ccff)
pb.savev(src, 'jpeg', [], [])

niced = []
it.os.nice = lambda n: niced.append(n)          # record instead of lowering this test's own priority
def run(*extra):
    out = os.path.join(tmp, f'out{len(niced)}-{len(extra)}.jpg')
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(io.StringIO()):
        code = it.main(['imagetool.py', 'thumbs', json.dumps([[src, 250, 140, out]])] + list(extra))
    return code, out, buf.getvalue()

code, out, printed = run('--background')
check(code == 0 and os.path.exists(out), 'thumbs --background makes the thumbnail')
check(niced == [it.BACKGROUND_NICENESS] and it.BACKGROUND_NICENESS >= 10, f'and lowers its priority first: nice({niced})')
check(json.loads(printed.splitlines()[0])['ok'] is True, 'reports as usual')
niced.clear()
code, out, _ = run()
check(code == 0 and os.path.exists(out) and niced == [], 'without the flag: same thumbnail, priority untouched')
code, _, _ = run('--whatever')
check(code == 2 and niced == [], 'an unknown extra argument is refused (usage, exit 2)')

print(('PASSED' if fails == 0 else 'FAILED') + f' ({fails} failures)')
sys.exit(1 if fails else 0)
