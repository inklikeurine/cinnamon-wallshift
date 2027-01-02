#!/usr/bin/python3
"""
Wallshift imagetool.py — builds the applet's images with GdkPixbuf, the image
library Cinnamon itself loads wallpapers with, so no extra package is needed.
Run by ThumbnailCache.js as a separate process, so decoding
and scaling large images never stalls the desktop.

Usage:
  /usr/bin/python3 imagetool.py thumb IMAGE WIDTH HEIGHT OUTPUT
      A WIDTH×HEIGHT fill-and-crop thumbnail.
  /usr/bin/python3 imagetool.py thumbs JOBS_JSON [--background]
      JOBS_JSON: [[IMAGE, WIDTH, HEIGHT, OUTPUT], ...] — many thumbnails in one
      process (starting Python costs far more than one thumbnail). One line per
      job on stdout as soon as it is done: {"output", "ok"[, "error"]}. A failed
      job does not stop the rest; the exit code is 0 unless JOBS_JSON is bad.
      --background: thumbnails made ahead of time; run at low CPU priority
      (and so low disk priority), out of the way of everything else.

Photos stored sideways with an EXIF orientation tag (JPEG) are turned upright
first, as photo viewers show them.

Output is JPEG, written beside OUTPUT and renamed into place, so a reader never
sees a half-written file. Exits non-zero with a message on stderr on failure.
"""

import json
import os
import sys

import gi
gi.require_version('GdkPixbuf', '2.0')
from gi.repository import GdkPixbuf, GLib


def _image_size(path):
    fmt, w, h = GdkPixbuf.Pixbuf.get_file_info(path)
    if fmt is None or w <= 0 or h <= 0:
        raise ValueError('not a readable image: ' + path)
    return w, h


BACKGROUND_NICENESS = 15   # thumbs --background: well below anything the user is doing
_MAX_SEGMENTS = 64    # JPEG segments looked at before giving up on finding EXIF


def _exif_orientation(path):
    """The EXIF orientation (1-8) of a JPEG, 1 when it has none or is not a
    JPEG. Reads only the segments before the image data, never decodes."""
    try:
        with open(path, 'rb') as f:
            if f.read(2) != b'\xff\xd8':
                return 1
            for _ in range(_MAX_SEGMENTS):
                marker = f.read(2)
                if len(marker) < 2 or marker[0] != 0xFF:
                    return 1
                kind = marker[1]
                if kind == 0xFF:              # fill byte: the marker follows
                    f.seek(-1, 1)
                    continue
                if kind in (0xDA, 0xD9):      # image data / end: no EXIF before it
                    return 1
                if kind == 0x01 or 0xD0 <= kind <= 0xD7:
                    continue                  # markers without a length
                length = int.from_bytes(f.read(2), 'big')
                if length < 2:
                    return 1
                if kind != 0xE1:
                    f.seek(length - 2, 1)
                    continue
                data = f.read(length - 2)
                if data[:6] == b'Exif\x00\x00':
                    return _tiff_orientation(data[6:])
    except OSError:
        pass
    return 1


def _tiff_orientation(t):
    """Orientation tag (0x0112) of the first IFD of an EXIF TIFF block, or 1."""
    order = {b'II': 'little', b'MM': 'big'}.get(t[:2])
    if order is None or int.from_bytes(t[2:4], order) != 42:
        return 1
    ifd = int.from_bytes(t[4:8], order)
    if ifd + 2 > len(t):
        return 1
    for i in range(int.from_bytes(t[ifd:ifd + 2], order)):
        e = ifd + 2 + 12 * i
        if e + 12 > len(t):
            break
        if int.from_bytes(t[e:e + 2], order) == 0x0112:
            if int.from_bytes(t[e + 2:e + 4], order) != 3:   # SHORT
                return 1
            v = int.from_bytes(t[e + 8:e + 10], order)
            return v if 1 <= v <= 8 else 1
    return 1


def _upright(img, orientation):
    """img turned the way EXIF orientation says (the same eight cases as
    GdkPixbuf's apply_embedded_orientation)."""
    R = GdkPixbuf.PixbufRotation
    if orientation == 2:
        return img.flip(True)
    if orientation == 3:
        return img.rotate_simple(R.UPSIDEDOWN)
    if orientation == 4:
        return img.flip(False)
    if orientation == 5:
        return img.rotate_simple(R.CLOCKWISE).flip(True)
    if orientation == 6:
        return img.rotate_simple(R.CLOCKWISE)
    if orientation == 7:
        return img.rotate_simple(R.CLOCKWISE).flip(False)
    if orientation == 8:
        return img.rotate_simple(R.COUNTERCLOCKWISE)
    return img


def _new_canvas(w, h):
    canvas = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, False, 8, w, h)
    canvas.fill(0x000000ff)
    return canvas


def _place(canvas, img, ox, oy):
    """Draw img with its top-left at (ox, oy), clipped to the canvas.
    Transparent pixels show the black below."""
    x0 = max(0, ox)
    y0 = max(0, oy)
    x1 = min(ox + img.get_width(), canvas.get_width())
    y1 = min(oy + img.get_height(), canvas.get_height())
    if x1 <= x0 or y1 <= y0:
        return
    img.composite(canvas, x0, y0, x1 - x0, y1 - y0, ox, oy,
                  1.0, 1.0, GdkPixbuf.InterpType.NEAREST, 255)


def _draw(canvas, path):
    """Scale one image, upright, to fill the canvas, cropping the overflow."""
    orientation = _exif_orientation(path)
    turned = orientation in (5, 6, 7, 8)     # stored sideways: width and height swap
    iw, ih = _image_size(path)
    if turned:
        iw, ih = ih, iw                      # the size as shown

    w, h = canvas.get_width(), canvas.get_height()
    s = max(w / iw, h / ih)
    sw, sh = max(1, round(iw * s)), max(1, round(ih * s))
    # Loading straight at the target size lets the JPEG decoder skip detail it
    # would throw away — much faster than decoding in full and then scaling.
    # A sideways photo is loaded at the swapped size, then turned.
    lw, lh = (sh, sw) if turned else (sw, sh)
    try:
        img = GdkPixbuf.Pixbuf.new_from_file_at_scale(path, lw, lh, False)
    except GLib.Error:
        # GdkPixbuf 2.42 refuses a scaled load of an animated GIF over 64 KiB
        # ("Not all frames of the GIF image were loaded"); a plain load still
        # gives the first frame.
        img = GdkPixbuf.Pixbuf.new_from_file(path).scale_simple(
            lw, lh, GdkPixbuf.InterpType.BILINEAR)
    img = _upright(img, orientation)
    _place(canvas, img, (w - sw) // 2, (h - sh) // 2)


def _save(canvas, output, quality):
    tmp = output + '.part'
    try:
        canvas.savev(tmp, 'jpeg', ['quality'], [str(quality)])
        os.replace(tmp, output)
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise


def thumb(path, w, h, output):
    canvas = _new_canvas(w, h)
    _draw(canvas, path)
    _save(canvas, output, 85)


def thumbs(jobs):
    for path, w, h, output in jobs:
        try:
            thumb(path, int(w), int(h), output)
            line = {'output': output, 'ok': True}
        except Exception as e:
            line = {'output': output, 'ok': False, 'error': str(e)}
        sys.stdout.write(json.dumps(line) + '\n')
        sys.stdout.flush()


def main(argv):
    try:
        if len(argv) in (3, 4) and argv[1] == 'thumbs' and argv[3:] in ([], ['--background']):
            if argv[3:]:
                os.nice(BACKGROUND_NICENESS)
            thumbs(json.loads(argv[2]))
        elif len(argv) == 6 and argv[1] == 'thumb':
            thumb(argv[2], int(argv[3]), int(argv[4]), argv[5])
        else:
            sys.stderr.write(__doc__)
            return 2
    except Exception as e:
        sys.stderr.write('%s\n' % e)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
