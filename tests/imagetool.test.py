#!/usr/bin/python3
"""imagetool.py (0.2.1, replaces ImageMagick): thumbnails checked by pixel
colour (fill-and-crop, transparency over black, every format), and the failure
paths (non-zero exit, message on stderr, no half-written or clobbered output).
Test images are made with GdkPixbuf, so the suite itself needs no ImageMagick
either, and no shipped file may run it."""
import json, os, re, subprocess, sys, tempfile

import gi
gi.require_version('GdkPixbuf', '2.0')
from gi.repository import GdkPixbuf

APPLET = sys.argv[1]
TOOL = os.path.join(APPLET, 'imagetool.py')
fails = 0
def check(cond, msg):
    global fails
    print(('  ok   ' if cond else '  FAIL ') + msg)
    if not cond: fails += 1

tmp = tempfile.mkdtemp(prefix='wallshift-imagetool-')
RED, BLUE, GREEN, BLACK, WHITE = (255, 0, 0), (0, 0, 255), (0, 255, 0), (0, 0, 0), (255, 255, 255)

def make(name, w, h, blocks, alpha=False, fmt='png'):
    """An image filled with blocks [(x, y, w, h, (r, g, b[, a]))], first block = background."""
    pb = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, alpha, 8, w, h)
    for bx, by, bw, bh, c in blocks:
        r, g, b = c[:3]
        a = c[3] if len(c) > 3 else 255
        pb.new_subpixbuf(bx, by, bw, bh).fill((r << 24) | (g << 16) | (b << 8) | a)
    path = os.path.join(tmp, name)
    pb.savev(path, fmt, [], [])
    return path

def px(path, x, y):
    pb = GdkPixbuf.Pixbuf.new_from_file(path)
    data, n, rs = pb.get_pixels(), pb.get_n_channels(), pb.get_rowstride()
    i = y * rs + x * n
    return tuple(data[i:i + 3])

def near(c, want, tol=40):
    return all(abs(a - b) <= tol for a, b in zip(c, want))

def tool(*args):
    return subprocess.run(['/usr/bin/python3', TOOL] + [str(a) for a in args],
                          capture_output=True, text=True, timeout=60)

def one(src, name, w=100, h=100):
    """A w×h thumbnail of src; return the output path."""
    out = os.path.join(tmp, 'one-%s.jpg' % name)
    r = tool('thumb', src, w, h, out)
    check(r.returncode == 0, '%s: exit 0 (%s)' % (name, r.stderr.strip()))
    return out

def parts():
    return [f for f in os.listdir(tmp) if f.endswith('.part')]

# 200×100, left half red, right half blue.
wide = make('wide.png', 200, 100, [(0, 0, 200, 100, RED), (100, 0, 100, 100, BLUE)])

print('fill-and-crop (200×100 red|blue source into a 100×100 thumbnail)')
o = one(wide, 'zoom')
check(near(px(o, 25, 50), RED) and near(px(o, 75, 50), BLUE), 'fills the thumbnail, centre kept')
check(near(px(o, 25, 2), RED) and near(px(o, 75, 97), BLUE), 'no black bar top or bottom')
check(near(px(o, 2, 50), RED), 'sides cropped (left edge is red, not black)')
check(GdkPixbuf.Pixbuf.get_file_info(o)[0].get_name() == 'jpeg', 'output is a JPEG')

print('transparency')
clear = make('clear.png', 50, 50, [(0, 0, 50, 50, (255, 255, 255, 0))], alpha=True)
o = one(clear, 'clear')
check(near(px(o, 50, 50), BLACK), 'fully transparent pixels show black (ImageMagick showed white)')
half = make('half.png', 50, 50, [(0, 0, 50, 50, (255, 255, 255, 128))], alpha=True)
o = one(half, 'half')
check(near(px(o, 50, 50), (128, 128, 128), 20), 'half-transparent white over black is mid-grey')

print('formats')
for fmt, ext in [('jpeg', 'jpg'), ('bmp', 'bmp'), ('webp', 'webp')]:
    try:
        p = make('fmt.' + ext, 80, 60, [(0, 0, 80, 60, BLUE)], fmt=fmt)
    except Exception as e:
        print('  skip %s: no GdkPixbuf saver on this machine (%s)' % (fmt, e))
        continue
    o = one(p, fmt)
    check(near(px(o, 50, 50), BLUE), '%s source' % fmt)

print('animated GIF over 64 KiB (GdkPixbuf 2.42 refuses a scaled load of it)')
gif = os.path.join(sys.argv[2], 'fixtures', 'animated-over-64k.gif')
for w, h in ((100, 100), (250, 140), (140, 250)):
    o = one(gif, 'gif-%dx%d' % (w, h), w, h)
    check(GdkPixbuf.Pixbuf.get_file_info(o)[1:] == (w, h), 'gif: %d×%d thumbnail written' % (w, h))
r = tool('thumbs', json.dumps([[gif, 250, 140, os.path.join(tmp, 'gif-batch.jpg')]]))
check(r.returncode == 0 and json.loads(r.stdout)['ok'] is True, 'gif in a batch: ok (%s)' % r.stdout.strip())

print('thumbnails')
t = os.path.join(tmp, 'thumb.jpg')
r = tool('thumb', wide, 250, 140, t)
pb = GdkPixbuf.Pixbuf.new_from_file(t) if r.returncode == 0 else None
check(pb is not None and (pb.get_width(), pb.get_height()) == (250, 140), 'landscape thumb is exactly 250×140')
check(pb is not None and near(px(t, 60, 70), RED) and near(px(t, 190, 70), BLUE), 'thumb is fill-and-crop (zoom)')
r = tool('thumb', wide, 140, 250, t)
pb = GdkPixbuf.Pixbuf.new_from_file(t) if r.returncode == 0 else None
check(pb is not None and (pb.get_width(), pb.get_height()) == (140, 250), 'portrait thumb is exactly 140×250')

print('failures')
out = os.path.join(tmp, 'keep.jpg')
tool('thumb', wide, 100, 100, out)
before = os.stat(out).st_mtime_ns
junk = os.path.join(tmp, 'junk.jpg'); open(junk, 'w').write('not an image')
for name, src in [('missing file', os.path.join(tmp, 'nope.jpg')), ('not an image', junk)]:
    r = tool('thumb', src, 100, 100, out)
    check(r.returncode == 1 and 'not a readable image' in r.stderr, '%s: exit 1 with a message' % name)
    r = tool('thumb', src, 250, 140, os.path.join(tmp, 'bad-thumb.jpg'))
    check(r.returncode == 1 and not os.path.exists(os.path.join(tmp, 'bad-thumb.jpg')), '%s: thumb fails, writes nothing' % name)
check(os.stat(out).st_mtime_ns == before, 'existing output left alone on failure')
# A missing folder rather than a read-only one: root (or a user namespace) writes through 0555.
r = tool('thumb', wide, 100, 100, os.path.join(tmp, 'gone', 'out.jpg'))
check(r.returncode == 1 and r.stderr.strip() != '', 'unwritable output path: exit 1 with a message')
check(parts() == [] and not os.path.exists(os.path.join(tmp, 'gone')), 'no .part files left behind')
# The .part file is written, then cannot be renamed into place (a folder is in the way).
taken = os.path.join(tmp, 'taken.jpg'); os.mkdir(taken)
r = tool('thumb', wide, 100, 100, taken)
check(r.returncode == 1 and parts() == [], 'rename fails after writing: exit 1, the .part file is removed')
r = tool('thumbs', json.dumps([[wide, 100, 100, taken]]))
check(r.returncode == 0 and json.loads(r.stdout)['ok'] is False and parts() == [], 'same in a batch')
check(tool().returncode == 2 and tool('thumb', wide).returncode == 2, 'wrong arguments: usage, exit 2')
r = tool('compose', json.dumps({'width': 10, 'height': 10, 'output': os.path.join(tmp, 'c.jpg'), 'monitors': []}))
check(r.returncode == 2 and not os.path.exists(os.path.join(tmp, 'c.jpg')),
      'there is no compose command: only thumbnails are made')

print('batch thumbnails (0.2.3)')
jobs = [[wide, 250, 140, os.path.join(tmp, 'b1.jpg')],
        [junk, 250, 140, os.path.join(tmp, 'b2.jpg')],
        [wide, 140, 250, os.path.join(tmp, 'b3.jpg')]]
r = tool('thumbs', json.dumps(jobs))
lines = [json.loads(l) for l in r.stdout.splitlines() if l.strip()]
check(r.returncode == 0, 'exit 0 even with a bad image in the batch')
check([l['output'] for l in lines] == [j[3] for j in jobs], 'one result line per job, in order')
check([l['ok'] for l in lines] == [True, False, True], 'the bad image fails alone')
check('not a readable image' in lines[1].get('error', ''), 'failure line carries the reason')
sizes = [(GdkPixbuf.Pixbuf.new_from_file(j[3]).get_width(), GdkPixbuf.Pixbuf.new_from_file(j[3]).get_height())
         for j, l in zip(jobs, lines) if l['ok']]
check(sizes == [(250, 140), (140, 250)], 'batch thumbnails have the requested sizes')
check(not os.path.exists(jobs[1][3]) and parts() == [], 'nothing written for the bad one, no .part left')
check(tool('thumbs', '{bad json').returncode == 1, 'malformed batch: exit 1')

print('file')
check(os.access(TOOL, os.X_OK), 'imagetool.py is executable')
check(open(TOOL).readline().strip() == '#!/usr/bin/python3', 'shebang is /usr/bin/python3')
src = open(TOOL).read()
check('subprocess' not in src and 'magick' not in src.lower(), 'runs nothing else, mentions no ImageMagick')
hits = []
for folder, _dirs, files in os.walk(APPLET):
    for f in files:
        if f.endswith(('.js', '.py')):
            text = open(os.path.join(folder, f), encoding='utf-8').read()
            if re.search(r'''['"](convert|identify|magick|mogrify|composite)['"]''', text) or 'imagemagick' in text.lower():
                hits.append(os.path.relpath(os.path.join(folder, f), APPLET))
check(hits == [], 'no shipped file runs or mentions ImageMagick: %r' % hits)

print(('PASSED' if fails == 0 else 'FAILED') + f' ({fails} failures)')
sys.exit(1 if fails else 0)
