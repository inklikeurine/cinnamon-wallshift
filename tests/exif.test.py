#!/usr/bin/python3
"""Photos turned upright by their EXIF orientation (0.3.0, #7), in
thumbnails. The orientation is read from the JPEG's own segments without
decoding it; the eight cases turn the image exactly as GdkPixbuf's
apply_embedded_orientation does; a sideways photo is scaled by its upright
size. Test photos are GdkPixbuf JPEGs with a made-up EXIF block spliced in."""
import importlib.util, json, os, subprocess, sys, tempfile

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

spec = importlib.util.spec_from_file_location('imagetool', TOOL)
it = importlib.util.module_from_spec(spec); spec.loader.exec_module(it)
tmp = tempfile.mkdtemp(prefix='wallshift-exif-')

def exif_segment(orientation, order='II'):
    """An APP1 segment: Exif header, TIFF header, one IFD with the orientation tag."""
    bo = 'little' if order == 'II' else 'big'
    tiff = order.encode() + (42).to_bytes(2, bo) + (8).to_bytes(4, bo)
    ifd = ((1).to_bytes(2, bo) + (0x0112).to_bytes(2, bo) + (3).to_bytes(2, bo) + (1).to_bytes(4, bo)
           + orientation.to_bytes(2, bo) + b'\0\0' + (0).to_bytes(4, bo))
    payload = b'Exif\0\0' + tiff + ifd
    return b'\xff\xe1' + (len(payload) + 2).to_bytes(2, 'big') + payload

def photo(name, orientation, order='II', w=200, h=100):
    """A w×h JPEG: left half red, right half blue, top-left corner green; with
    an EXIF orientation tag after the JFIF header (as cameras write it)."""
    pb = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, False, 8, w, h)
    pb.new_subpixbuf(0, 0, w // 2, h).fill(0xff0000ff)
    pb.new_subpixbuf(w // 2, 0, w - w // 2, h).fill(0x0000ffff)
    pb.new_subpixbuf(0, 0, w // 8, h // 4).fill(0x00ff00ff)
    plain = os.path.join(tmp, 'plain-' + name)
    pb.savev(plain, 'jpeg', ['quality'], ['95'])
    data = open(plain, 'rb').read()
    jfif_end = 4 + int.from_bytes(data[4:6], 'big')      # SOI + APP0
    path = os.path.join(tmp, name)
    if orientation is None:
        open(path, 'wb').write(data)
    else:
        open(path, 'wb').write(data[:jfif_end] + exif_segment(orientation, order) + data[jfif_end:])
    return path

def px(pb_or_path, x, y):
    pb = pb_or_path if isinstance(pb_or_path, GdkPixbuf.Pixbuf) else GdkPixbuf.Pixbuf.new_from_file(pb_or_path)
    data, n, rs = pb.get_pixels(), pb.get_n_channels(), pb.get_rowstride()
    i = y * rs + x * n
    return tuple(data[i:i + 3])

def colour(p):
    r, g, b = p
    if r > 150 and g < 100 and b < 100: return 'red'
    if b > 150 and r < 100 and g < 100: return 'blue'
    if g > 150 and r < 100 and b < 100: return 'green'
    if r < 40 and g < 40 and b < 40: return 'black'
    return 'mixed %r' % (p,)

print('reading the orientation')
for o in range(1, 9):
    check(it._exif_orientation(photo(f'o{o}.jpg', o)) == o, f'orientation {o} (Intel byte order)')
check(it._exif_orientation(photo('mm6.jpg', 6, 'MM')) == 6, 'Motorola byte order')
check(it._exif_orientation(photo('none.jpg', None)) == 1, 'no EXIF → 1')
png = os.path.join(tmp, 'p.png'); GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, False, 8, 4, 4).savev(png, 'png', [], [])
check(it._exif_orientation(png) == 1, 'not a JPEG → 1')
bad = os.path.join(tmp, 'cut.jpg'); open(bad, 'wb').write(open(os.path.join(tmp, 'o6.jpg'), 'rb').read()[:30])
check(it._exif_orientation(bad) == 1, 'cut-off file → 1, no exception')
check(it._exif_orientation(os.path.join(tmp, 'missing.jpg')) == 1, 'missing file → 1, no exception')
odd = os.path.join(tmp, 'odd.jpg')
d = open(os.path.join(tmp, 'o1.jpg'), 'rb').read()
open(odd, 'wb').write(d.replace(b'\x12\x01\x03\x00\x01\x00\x00\x00\x01\x00', b'\x12\x01\x03\x00\x01\x00\x00\x00\x09\x00', 1))
check(it._exif_orientation(odd) == 1, 'an out-of-range value (9) → 1')

print('turning: the same as GdkPixbuf, all eight cases')
for o in range(1, 9):
    pb = GdkPixbuf.Pixbuf.new_from_file(os.path.join(tmp, f'o{o}.jpg'))
    check(pb.get_option('orientation') == str(o), f'{o}: GdkPixbuf reads the same tag')
    want, got = pb.apply_embedded_orientation(), it._upright(pb, o)
    same = (want.get_width(), want.get_height()) == (got.get_width(), got.get_height()) and \
           want.get_pixels() == got.get_pixels()
    check(same, f'{o}: same pixels as apply_embedded_orientation')

def run(*args):
    return subprocess.run(['/usr/bin/python3', TOOL] + list(args), capture_output=True, text=True)

print('thumbnails come out upright: all eight orientations, single and in a batch')
# The corners (top-left, top-right, bottom-left, bottom-right) of each upright
# picture. The stored photo has green, blue, red, blue there.
CORNERS = {1: ('green', 'blue', 'red', 'blue'), 2: ('blue', 'green', 'blue', 'red'),
           3: ('blue', 'red', 'blue', 'green'), 4: ('red', 'blue', 'green', 'blue'),
           5: ('green', 'red', 'blue', 'blue'), 6: ('red', 'green', 'blue', 'blue'),
           7: ('blue', 'blue', 'red', 'green'), 8: ('blue', 'blue', 'green', 'red')}
def corners(pb):
    w, h = pb.get_width(), pb.get_height()
    return tuple(colour(px(pb, x, y)) for x, y in ((5, 5), (w - 6, 5), (5, h - 6), (w - 6, h - 6)))
jobs = []
for o in range(1, 9):
    w, h = (100, 200) if o >= 5 else (200, 100)    # the upright size: nothing is cropped
    out = os.path.join(tmp, f'thumb{o}.jpg')
    r = run('thumb', os.path.join(tmp, f'o{o}.jpg'), str(w), str(h), out)
    check(r.returncode == 0, f'{o}: made ({r.stderr.strip()})')
    pb = GdkPixbuf.Pixbuf.new_from_file(out)
    check((pb.get_width(), pb.get_height()) == (w, h), f'{o}: {w}×{h}')
    check(corners(pb) == CORNERS[o], f'{o}: corners {CORNERS[o]}: {corners(pb)}')
    jobs.append([os.path.join(tmp, f'o{o}.jpg'), w, h, os.path.join(tmp, f'batch{o}.jpg')])
r = run('thumbs', json.dumps(jobs))
check(r.returncode == 0 and [json.loads(l)['ok'] for l in r.stdout.splitlines()] == [True] * 8, 'batch: all made')
for o, job in enumerate(jobs, 1):
    pb = GdkPixbuf.Pixbuf.new_from_file(job[3])
    check(corners(pb) == CORNERS[o], f'{o} in a batch: corners {corners(pb)}')

print('a sideways photo is scaled and cropped by its upright size')
def thumb(name, w, h):
    out = os.path.join(tmp, f'crop-{w}x{h}-{name}')
    r = run('thumb', os.path.join(tmp, name), str(w), str(h), out)
    check(r.returncode == 0, f'{name} {w}×{h} ({r.stderr.strip()})')
    pb = GdkPixbuf.Pixbuf.new_from_file(out)
    check((pb.get_width(), pb.get_height()) == (w, h), f'{name}: {w}×{h}')
    return pb
# 6 = turn clockwise: the photo's red left half becomes the top, its green corner the top right.
pb = thumb('o6.jpg', 140, 250)
check(colour(px(pb, 70, 10)) == 'red' and colour(px(pb, 70, 240)) == 'blue', '6: red on top, blue at the bottom')
check(colour(px(pb, 130, 10)) == 'green', '6: green corner top right')
# 100×200 upright into a landscape thumbnail: the middle is kept, top and bottom cut off.
pb = thumb('o6.jpg', 200, 100)
check(corners(pb) == ('red', 'red', 'blue', 'blue'), f'6 into 200×100: middle band, green cut off: {corners(pb)}')
pb = thumb('o8.jpg', 400, 800)
check(colour(px(pb, 200, 50)) == 'blue' and colour(px(pb, 200, 750)) == 'red', '8 (turned counter-clockwise): blue top')
pb = thumb('none.jpg', 200, 100)
check(corners(pb) == CORNERS[1], 'an untagged photo is unchanged')

print('broken or odd EXIF: the thumbnail is still made, as stored')
good = open(os.path.join(tmp, 'o6.jpg'), 'rb').read()
def patched(name, old, new):
    assert old in good, name
    open(os.path.join(tmp, name), 'wb').write(good.replace(old, new, 1))
    return name
TAG = b'\x12\x01\x03\x00'          # tag 0x0112, type SHORT, Intel byte order
for name in ('odd.jpg',                                                    # value 9
             patched('order.jpg', b'Exif\0\0II', b'Exif\0\0XX'),            # unknown byte order
             patched('ifd.jpg', b'II*\0\x08\0\0\0', b'II*\0\xff\xff\0\0'),     # IFD past the end
             patched('type.jpg', TAG, b'\x12\x01\x04\x00')):                 # not a SHORT
    check(it._exif_orientation(os.path.join(tmp, name)) == 1, f'{name}: read as 1')
    pb = thumb(name, 200, 100)
    check(corners(pb) == CORNERS[1], f'{name}: shown as stored: {corners(pb)}')

print(('PASSED' if fails == 0 else 'FAILED') + f' ({fails} failures)')
sys.exit(1 if fails else 0)
