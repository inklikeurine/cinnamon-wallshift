# Wallshift

Rotates your desktop wallpaper from local image folders on a timer, with real
multi-monitor support: each monitor can have its own folder, scaling mode and
pause state, or switch on Sync mode to show the same image everywhere.

Cinnamon has per-monitor wallpapers and a per-monitor slideshow of its own. What
Wallshift adds is control and browsing: a thumbnail carousel, a history to step
back through, Next and Pause for a single monitor, swapping images between
monitors, favorites and trash, keyboard shortcuts, random order without repeats,
images from subfolders, and intervals from 10 seconds (Cinnamon's slideshow
counts in whole minutes).

Purely local — no downloads, no internet.

## Features

- **Timed rotation** — configurable interval (minimum 10 s, default 5 min).
- **Three orders** — random without repeats, pure random, or alphabetical.
- **Per-monitor** folder, scaling (zoom / fit / stretch / center / tile), enable and pause.
- **Sync mode** — one image on every monitor.
- **History** — Previous / Next for all monitors, or per monitor.
- **Swap Images** — rotate the current images across monitors.
- **Carousel** — an on-screen thumbnail strip per monitor, from the top or bottom
  edge: scroll, click to apply, favorite or trash. Its controls sit in a tab on the
  strip; collapse it to just the tab, which keeps Favorite and Trash. Three
  thumbnail sizes; file names on hover, always or never. It stays clear of
  panels, including auto-hiding ones.
- **Favorites & Trash** — copy the current image to a favorites folder (or take it
  out again), or send it to the system trash and drop it from rotation.
- **Monitor detection** — reacts to plug/unplug, optionally re-checks on a timer, and
  has a manual *Refresh Monitors* action for port swaps the desktop doesn't announce.
- **Follows your theme** — the carousel takes its colours from the Cinnamon theme
  and changes with it.
- **Panel icon** — tooltip with the time to the next change and what's paused;
  scroll for previous / next; middle-click to pause.
- **Keyboard shortcuts** — for Next, Previous, Pause, Swap and the carousel (on the
  monitor under the mouse pointer). None are set until you choose them.
- **Cinnamon's own slideshow** — on the monitors Wallshift rotates, Cinnamon's
  built-in slideshow is turned off (with a one-time notice), so the two never
  fight over the wallpaper. Turn it back on in *System Settings → Backgrounds* and
  Wallshift pauses those monitors instead of fighting it.
- Optional change notifications.

## Requirements

- Cinnamon 6.8+ (Linux Mint 27+), X11 and Wayland.
- Nothing else to install: carousel thumbnails use GdkPixbuf (the image library
  Cinnamon loads wallpapers with) through Python, both part of every Cinnamon
  install.
- The settings window uses Cinnamon's own settings modules (part of `cinnamon`)
  and `python3-xapp`, both installed with Cinnamon on Linux Mint.

## Install

On Linux Mint 22.3, install
[version 0.4.0](https://github.com/inklikeurine/cinnamon-wallshift/releases/tag/v0.4.0):
it is the last one that works there.

Follow the instructions on the [release page](https://github.com/inklikeurine/cinnamon-wallshift/releases).
They copy the applet's folder, `files/wallshift@inklikeurine`, into
`~/.local/share/cinnamon/applets/`; then add Wallshift from
*System Settings → Applets*.

## Usage

1. Add **Wallshift** to a panel (*Right-click panel → Applets*).
2. Right-click the icon → **Configure…** and pick a wallpaper folder on the General
   tab. Each detected monitor gets its own tab for folder, scaling and enable.
3. Left-click the icon for Next / Previous / Pause / Swap and the per-monitor menus.
   With one monitor, and in Sync mode, the image items sit directly in the menu.
   In Sync mode there is no *Swap Images*, and *Carousel (on …)* says which
   monitor it opens on: the primary one, or another if the primary is turned off
   in Wallshift or runs Cinnamon's slideshow. Turn on *Carousel* to browse thumbnails.
   With one monitor, the *Pause Rotation* switch also shows and ends a pause of
   that monitor (see *Notes / caveats*).
4. Scroll on the icon to step through wallpapers; middle-click to pause or resume.

Settings (*Configure…*, or the gear in *System Settings → Applets* — both open the
same window):

- **Folders** — the wallpaper folder (default for every monitor, and the pool in
  Sync mode) and the favorites folder.
- **Rotation** — interval, order, change notifications.
- **Carousel** — which edge it comes in from, thumbnail size, file names, and
  whether it closes after you pick an image.
- **Monitors** — Sync mode, the periodic re-check (on/off and interval) and
  *Refresh Monitors*.
- **Keyboard shortcuts** — click a shortcut's box and press the keys (Backspace
  clears it). A combination already in use elsewhere asks before taking it over.
  These rows need Wallshift to be on a panel.
- **One tab per monitor** — enable, scaling, and a folder of its own (the clear
  button goes back to the default folder). Tabs come and go while the window is
  open as monitors are plugged in or unplugged.

The window looks like every other applet's settings, ☰ menu included (import,
export, reset to defaults, reload the applet).

## Supported formats

JPEG, PNG, WebP, BMP, GIF (first frame), AVIF (when the AVIF image loader for GdkPixbuf is installed).
Folders are scanned recursively; hidden files are skipped. Photos stored sideways
with an EXIF orientation tag (JPEG) are shown upright, in wallpapers and thumbnails.

## Notes / caveats

- Runtime data lives in `~/.local/share/wallshift/` (current images, history,
  pause flags, trashed paths, a short record of what Wallshift turned off in
  Cinnamon's own slideshow and per-monitor config). Carousel thumbnails are kept
  in `~/.cache/wallshift/thumbnails/`. They are made ahead of time, in the
  background at low priority, starting a minute after login (about 40 ms of CPU
  and 10 KB of disk per image, once), so scrolling the carousel doesn't wait
  for them; a couple of minutes after login, the thumbnails of images no longer
  in your folders are deleted (not while a chosen folder is missing, such as an
  unplugged drive). Nothing is written to gsettings except the wallpaper itself
  and Cinnamon's slideshow switch (see below and *Removing Wallshift*).
  Wallshift reads the list of applets and the list of panels
  (`enabled-applets`, `panels-enabled`) to tell a removal from a reload, and
  never changes them. The wallpaper is each monitor's own image and fit, in
  Cinnamon's per-monitor wallpaper list; Wallshift sets
  *System Settings → Backgrounds* to one picture per monitor for that, and a
  monitor Wallshift doesn't rotate keeps the picture it had.
- The combined pictures older versions left in `~/.local/share/wallshift/cache/`
  are deleted, once neither Cinnamon's wallpaper list nor a Wallshift record
  points at them.
- Cinnamon's own slideshow (*System Settings → Backgrounds*): a monitor
  Wallshift rotates (enabled in Wallshift, and not paused) has it turned off,
  in the same write as Wallshift's first picture there, and a notice says so
  once. The slideshow is per monitor, so only those monitors change. Monitors
  disabled in Wallshift, and the slideshow's other settings (delay, order) are
  left alone. To use the slideshow instead, turn it back on in
  *System Settings → Backgrounds*: Wallshift does not fight it, but pauses those
  monitors, says so, and leaves the slideshow running there. To go back to
  Wallshift, turn *Pause Rotation* off for that monitor in the Wallshift menu:
  its slideshow is turned off again and rotation carries on. With one monitor
  connected that is the switch at the top of the menu; with several it is the
  one in the monitor's own submenu, and in Sync mode there is none, so turn
  Cinnamon's slideshow off again instead. While the slideshow runs on a monitor,
  its *Next Image*, *Previous Image*, *Favorite*, *Trash*, *Open in Image Viewer*
  and *Carousel* are greyed out (with one monitor, *Next Wallpaper* and
  *Previous Wallpaper* too), and the other monitors' changes leave it out, with
  no notification or history for it.
- *Favorite*, *Trash* and *Open in Image Viewer* work on the picture Wallshift put
  up. Where the monitor shows something else (a slideshow's last picture, or one
  you picked in Cinnamon's settings), they are greyed out until Wallshift's next
  picture there.
- **Removing Wallshift:** taking Wallshift off the panel, or deleting the panel
  it is on, turns Cinnamon's own slideshow back on, on exactly the monitors
  where Wallshift turned it off. The background mode you had (*mirror* or
  *spanned*) comes back too, but only if Wallshift also turned a slideshow off
  when it took over; otherwise the background stays at one picture per monitor.
  Nothing else is changed: the pictures stay as they are, and Cinnamon picks the
  slideshow's next picture itself. Where you had already turned the slideshow back on yourself, there is
  nothing to do and it is left alone, and the background mode then stays as
  Wallshift set it (one picture per monitor), since you made your own
  per-monitor choice. Reloading or updating Wallshift does not do any of this;
  nor does moving it or its panel, unplugging the monitor its panel is on, or a
  Cinnamon restart or logout.
- Network requests: none.
- Animated GIFs show their first frame only. AVIF needs the GdkPixbuf AVIF loader, which Cinnamon also needs to show AVIF wallpapers.
- Per-monitor settings follow the connector name (`HDMI-1`, `DP-2`, …). Moving a
  cable to another port moves the monitor to that port's settings.
- The shortest interval is 10 seconds.
- Images added to or removed from a wallpaper folder (or any folder inside it) join
  or leave the rotation a few seconds later. Up to 200 folders are watched in all;
  a folder with more inside it is checked every 30 minutes instead.
- Trash uses `gio trash`, never `rm`; Favorites copies the file. Removing a favorite
  sends the copy in the favorites folder to the system trash; an image that lives
  in the favorites folder itself is never removed that way.
- The carousel hides while a fullscreen window covers its monitor. On a portrait
  monitor it runs down the left (*Top edge*) or right (*Bottom edge*) side.
- Carousel colours are read from the theme's menu style. A theme that leaves menus
  transparent gets a neutral dark strip instead.
- Translations: strings are ready for translation (`po/`); none ship yet.
- Settings open in Wallshift's own window (`configure.py`) from both the applet's
  right-click *Configure…* and *System Settings → Applets*. `metadata.json` names it
  in `external-configuration-app` so there is only ever one settings window. It is
  built from Cinnamon's own settings widgets; it is a separate window only because
  Cinnamon's generated settings cannot add a tab per connected monitor.
- *Reset to defaults* in the ☰ menu resets the General settings, as in Cinnamon's
  own settings window; per-monitor choices are kept.

## AI-generated

This applet was generated by an AI agent under human direction. Use it at
your own risk; read the source before installing.

## License

AI code generators are trained on enormous pools of public code, released under
every license imaginable — permissive, copyleft, and non-commercial alike. The
origin of any individual generated line is untraceable. Output built from that
pool cannot honestly be owned by anyone.

My position: code built from the commons belongs to the commons. Since no one
can know which licenses any given line was originally released under,
AI-generated code should be treated as unlicensable — public domain by default.

Accordingly, all code in this repository is released into the public domain
under the [Unlicense](UNLICENSE).
