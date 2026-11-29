#!/usr/bin/python3
"""Photos turned upright by their EXIF orientation (0.3.0, #7), in composites
and thumbnails. The orientation is read from the JPEG's own segments without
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

print('thumbnails come out upright')
for o, top_right in ((1, 'blue'), (6, 'green'), (8, 'blue'), (3, 'red')):
    out = os.path.join(tmp, f'thumb{o}.jpg')
    r = run('thumb', os.path.join(tmp, f'o{o}.jpg'), '140', '250', out)
    check(r.returncode == 0, f'{o}: made ({r.stderr.strip()})')
    pb = GdkPixbuf.Pixbuf.new_from_file(out)
    check((pb.get_width(), pb.get_height()) == (140, 250), f'{o}: 140×250')
    check(colour(px(pb, 130, 10)) == top_right, f'{o}: top-right corner {top_right}: {colour(px(pb, 130, 10))}')
# 6 = turn clockwise: the photo's red left half becomes the top, its green corner the top right.
pb = GdkPixbuf.Pixbuf.new_from_file(os.path.join(tmp, 'thumb6.jpg'))
check(colour(px(pb, 70, 10)) == 'red' and colour(px(pb, 70, 240)) == 'blue', '6: red on top, blue at the bottom')

print('composites: scaled by the upright size')
def compose(path, w, h, scaling):
    out = os.path.join(tmp, f'c-{scaling}-{os.path.basename(path)}')
    job = {'width': w, 'height': h, 'output': out,
           'monitors': [{'path': path, 'x': 0, 'y': 0, 'width': w, 'height': h, 'scaling': scaling}]}
    r = run('compose', json.dumps(job))
    check(r.returncode == 0, f'compose {scaling} ({r.stderr.strip()})')
    return out
# A 200×100 photo tagged 6 is 100×200 upright: fit into 1000×1000 gives 500×1000, bars left and right.
fit = compose(os.path.join(tmp, 'o6.jpg'), 1000, 1000, 'fit')
check(colour(px(fit, 100, 500)) == 'black' and colour(px(fit, 900, 500)) == 'black', 'fit: black bars at the sides')
check(colour(px(fit, 500, 100)) == 'red' and colour(px(fit, 500, 900)) == 'blue', 'fit: red top, blue bottom')
plain_fit = compose(os.path.join(tmp, 'none.jpg'), 1000, 1000, 'fit')
check(colour(px(plain_fit, 500, 100)) == 'black', 'an untagged photo is unchanged (bars top and bottom)')
zoom = compose(os.path.join(tmp, 'o8.jpg'), 400, 800, 'zoom')
check(colour(px(zoom, 200, 50)) == 'blue' and colour(px(zoom, 200, 750)) == 'red', 'zoom, 8 (turned counter-clockwise): blue top')
center = compose(os.path.join(tmp, 'o6.jpg'), 400, 400, 'center')
check(colour(px(center, 200, 30)) == 'black' and colour(px(center, 200, 120)) == 'red'
      and colour(px(center, 120, 200)) == 'black', 'center: a 100×200 upright photo in the middle')
tile = compose(os.path.join(tmp, 'o6.jpg'), 300, 400, 'tile')
check(colour(px(tile, 50, 20)) == 'red' and colour(px(tile, 150, 20)) == 'red' and colour(px(tile, 50, 220)) == 'red',
      'tile: upright tiles, 100 wide and 200 high')
stretch = compose(os.path.join(tmp, 'o6.jpg'), 600, 300, 'stretch')
check(colour(px(stretch, 300, 30)) == 'red' and colour(px(stretch, 300, 270)) == 'blue', 'stretch: turned, then stretched')

print(('PASSED' if fails == 0 else 'FAILED') + f' ({fails} failures)')
sys.exit(1 if fails else 0)
