# Changelog

All notable changes to Wallshift are recorded here.
Versions follow `metadata.json` (`version`).

## [0.4.0] — 2026-12-27

### Added
- Cinnamon 6.8 (Linux Mint 27), on X11 and on Wayland. Each monitor gets its own
  picture and scaling through Cinnamon's per-monitor wallpapers, and Wallshift
  sets *System Settings → Backgrounds* to one picture per monitor. Cinnamon 6.6
  still works, on X11 only.
- Removing Wallshift (taking it off the panel, or deleting that panel) turns
  Cinnamon's slideshow back on where Wallshift had turned it off. On Cinnamon
  6.8 it then also brings back a mirrored or spanned background, if that is what
  you had, unless you had since turned the slideshow on yourself. Reloading,
  updating, logging out and unplugging a monitor don't count as removing it.

### Changed
- Wallshift and Cinnamon's own slideshow no longer run on the same monitor.
  Wallshift turns the slideshow off on the monitors it rotates, and tells you
  once. On Cinnamon 6.6 the slideshow has one switch for all monitors, so it
  goes off on all of them.
- If you turn Cinnamon's slideshow back on, Wallshift leaves it running, pauses
  those monitors (on Cinnamon 6.6, all of them) and tells you. To go back to
  Wallshift, turn *Pause Rotation* off for that monitor in the Wallshift menu.
  In Sync mode with several monitors there is no such switch: turn Cinnamon's
  slideshow off again instead.

### Fixed
- On Cinnamon 6.8 with several monitors, each monitor showed the middle of one
  joined picture instead of its own picture.
- After *Previous*, or stepping forward again through history, *Trash*,
  *Favorite*, *Open in Image Viewer*, *Swap*, the menu and the carousel now go
  by the picture on screen. Before, they went by the newest one, so *Trash*
  could remove a picture you weren't looking at. A login or reload while you are
  stepped back now keeps the pictures that were on screen.
- On Cinnamon 6.6, *Previous* could turn a paused monitor black.
- The carousel no longer opens on top of your panels, and the Wallshift menu,
  the main menu and the calendar now open in front of it, not behind it.
- Plugging in or unplugging a monitor is picked up at once. Before, Wallshift
  could stay one change behind until *Refresh Monitors* or the timed re-check.
- A monitor plugged in for the first time gets a picture right away, instead of
  staying black until the next change.
- Changing a setting or a monitor while Wallshift was still starting could stop
  the timed changes, although *Pause Rotation* showed off.
- If you paused one monitor and then disconnected the others, the menu had no way
  to resume it. With one monitor, the *Pause Rotation* switch at the top now
  shows that pause too, and turning it off ends it.

### Updating
- **0.4.0 is the last version for Cinnamon 6.6 (Linux Mint 22.3).** It works
  there, on X11. Later versions will need Cinnamon 6.8 (Linux Mint 27) or newer.
  If you are staying on Mint 22.3, you can keep using 0.4.0.
- Log out and back in after updating, so the new version loads. Your settings,
  history and favorites are kept.

## [0.3.0] — 2026-12-01

### Added
- Keyboard shortcuts for Next wallpaper, Previous wallpaper, Pause or resume,
  Swap images, and Show or hide the carousel (on the monitor under the mouse
  pointer). None are set until you choose them, in the settings window's
  General page under *Keyboard shortcuts*.
- Images you add to a wallpaper folder, or to any folder inside it, join the
  rotation a few seconds later, and images you delete leave it, without a
  restart. The current wallpaper stays, and "Random (no repeats)" carries on
  with its current round. Up to 200 folders are watched; a folder with more
  inside it is checked every 30 minutes instead.
- Carousel thumbnails are made ahead of time, quietly in the background,
  starting a minute after login, so scrolling the carousel no longer waits for
  them. Images near each monitor's current wallpaper come first.

### Fixed
- Photos stored sideways with a rotation tag (EXIF orientation, as phones and
  cameras write them) now show upright, in wallpapers and in carousel
  thumbnails.
- Collapsing the carousel to its tab no longer hides Favorite and Trash.
- Scrolling or jumping across the carousel no longer makes the desktop hitch:
  thumbnails load in the background.
- Old thumbnails no longer pile up. Once a session, two minutes after login,
  the thumbnails of images no longer in your folders are deleted (not while a
  chosen folder is missing, such as an unplugged drive).

### Changed
- Thumbnails moved to `~/.cache/wallshift/thumbnails`, the folder for files
  that can be made again; existing ones are moved at the first start. The
  wallpaper image stays in `~/.local/share/wallshift/cache`.
- Every thumbnail is made once more after updating, so photos show upright.
- Less disk writing on each wallpaper change: Wallshift's saved state is
  written in the background, and the desktop background settings are written
  once per change instead of twice.

### Updating
- Older versions could leave a few files behind that nothing uses any more.
  To remove them, run this once in a terminal. It is safe while Wallshift is
  running, and does nothing if the files aren't there:

  ```sh
  rm -f ~/.local/share/wallshift/cache/current_wallpaper.jpg \
        ~/.local/share/wallshift/cache/current_wallpaper.png \
        ~/.local/share/wallshift/cache/compositing_*.jpg \
        ~/.local/share/wallshift/monitors-cache.json
  ```

## [0.2.3] — 2026-11-09

### Fixed
- Opening the carousel no longer freezes the desktop. With a large folder
  (about 1,500 images) it used to lock everything for one to two seconds; it
  now opens in well under a tenth of a second, whatever the folder size.
- "Open in Image Viewer", "Open Image Folder" and the settings window now open
  correctly when the image name or folder contains quotes, `$` or similar
  characters.
- A hand-edited `monitor-config.json` with unexpected content (for example
  `null`, a list, or a number where a monitor's settings should be) no longer
  breaks the applet or the settings window; such entries count as defaults.

### Changed
- Uses less CPU and memory: monitors that share a folder scan it once, and
  carousel thumbnails are made several at a time instead of starting a new
  helper process for each one (2 instead of 24 for a screenful).
- Adding an image to Favorites copies it in the background, so a large image
  never makes the desktop stutter.
- Internal restructuring for reliability; nothing you see or set has changed.

## [0.2.2] — 2026-10-15

### Changed
- New icon: an orange tile in System Settings → Applets that shows on light
  and dark themes, and a matching Wallshift symbol on the panel (a picture
  frame that is also a repeat arrow). When rotation is paused the symbol
  keeps its shape and gains a pause mark, instead of turning into a plain
  pause symbol. Change notifications use the new symbol too.

### Fixed
- The panel icon was drawn smaller than the other panel icons: it was set
  before Cinnamon had placed the applet on the panel, so it never got the
  panel's icon size. It now matches its neighbours.

## [0.2.1] — 2026-10-15

### Fixed
- With sync off, every monitor showed the same image when ImageMagick was not
  installed. Compositing no longer needs ImageMagick (see below).
- With two or more monitors connected but only one of them having an image
  (a monitor switched off in Wallshift, or an empty folder), that image was
  shown on every monitor. The other monitors are now left black.

### Changed
- ImageMagick is no longer needed. The multi-monitor wallpaper and the
  carousel thumbnails are built by `imagetool.py` with GdkPixbuf, which comes
  with Cinnamon. It runs as a separate process, as ImageMagick did.

## [0.2.0] — 2026-10-12

### Changed
- The settings window looks like every other applet's settings: it is built
  from Cinnamon's own settings widgets (framed sections, rows, switches, spin
  buttons and file choosers), with the page switcher in the toolbar and the ☰
  menu (import, export, reset to defaults, reload). Number fields are
  Cinnamon's spin buttons (the number, then − and +). The General page is
  generated from `settings-schema.json`; longer explanations moved into
  tooltips. Window title "Wallshift".
- Monitor tabs follow the screen: plugging in or unplugging a monitor adds or
  removes its tab while the window is open.
- The applet is highlighted on the panel while its settings window is open,
  as with Cinnamon's own settings window.

### Removed
- `python3-dbus` is no longer needed (the window talks to Cinnamon through Gio).

## [0.1.0] — 2026-10-12

UI polish: a reworked carousel, a tidier panel menu and settings window, and the
whole applet following the system theme.

### Added
- **Carousel tab.** The controls (hide, favorite, trash, close) sit in a tab grown
  out of the strip, on its side facing into the desktop. Collapsing folds the strip
  away and leaves only the tab.
- **Carousel settings** (new *Carousel* section): come in from the top or bottom
  edge (left or right on a portrait monitor), thumbnail size (small / medium /
  large), file names on hover / always / never, and close after choosing an image.
- The carousel keeps clear of panels on its edge, including ones that auto-hide or
  intellihide, so a panel sliding out never covers it.
- File name on hover, tooltips on every carousel button, a check badge on the
  current image, a loading icon on thumbnails still being made, and a message
  instead of an empty strip when a folder has no images.
- The favorite button shows a filled star when the image is already in the
  favorites folder; clicking it again removes that copy (to the system trash).
  The menu item reads *Remove from Favorites* in that case.
- Panel tooltip shows when the next change is due, the image count and which
  monitors are paused.
- Scroll on the panel icon for the previous / next wallpaper; middle-click to pause
  or resume.
- A switch to turn off the periodic monitor re-check (*Settings → Monitors*).
- *Trash This Image* shows a notification saying what was moved to the trash.
- Translatable strings in the applet and the settings window, with a
  `po/wallshift@inklikeurine.pot` template.
- `icon.png` for System Settings and the Spices site.

### Changed
- **Everything follows the system theme.** The carousel takes its surface, text,
  border and accent colours from the active Cinnamon theme and updates when the
  theme changes; the stylesheet no longer holds any colours.
- Panel menu: an icon on every row of every menu. With one monitor its items sit
  directly in the menu (no submenu, no *Swap Images*); in Sync mode one *All
  monitors* submenu replaces the identical per-monitor ones; paused monitors are
  marked "· paused". *Show / Hide Carousel* is now a switch, long file names are cut
  with "…", *Pause All Rotation* is *Pause Rotation*, and *Open Wallpaper Folder*
  is *Open Image Folder* (it opens the current image's folder).
- Settings window: Folders section first; the interval is one row with a note when
  it is under the 10-second minimum; number fields read − n + and save shortly
  after the last click instead of on every step; a monitor's folder can be cleared
  back to the default; per-monitor folders are greyed out with a note in Sync mode;
  opening Configure again brings the open window forward instead of a second one.
- The wallpaper-change notification has a title and one line per monitor that
  changed ("Acer CB272U: forest.jpg"), with the Wallshift icon.
- Carousel opening and closing fade; the carousel hides while a fullscreen window
  covers its monitor, and re-opens in the right place after monitors change.
- On a portrait monitor the default (bottom) setting now puts the vertical strip on
  the right edge; choose *Top edge* for the left, where it used to be.

### Removed
- The `icon` key from `metadata.json` (Spices forbids it) and `icon.svg`, replaced
  by `icon.png`.

## [0.0.4] — 2026-10-12

Bug-fix release from the UI review.

### Fixed
- The panel icon showed the normal wallpaper icon after a reload or login even
  when rotation was paused; it now shows the pause icon whenever rotation is paused.
- An interval of 0 minutes was treated as 5 minutes, so "0 min 30 s" rotated every
  5 min 30 s. 0 minutes now means "seconds only", as the setting says (minimum 10 s).
- In Sync mode, clicking a carousel thumbnail changed only that monitor and broke
  sync. The image now goes to every enabled monitor.
- The carousel's dark-theme check could not fall back to the theme name (a missing
  import), so dark themes with a transparent panel got the light buttons.
- The tooltip said "1 images available", and restoring a saved image replaced the
  "No images found" hint with "0 images available". Both fixed.
- *System Settings → Applets → Configure* opened Cinnamon's generic settings window
  instead of Wallshift's own, so there were two different settings windows. Both
  entry points now open the same `configure.py` dialog.
- A carousel padding value without a unit was ignored by the theme engine.

## [0.0.3] — 2026-09-13

Bug-fix release: the applet now cleans up after itself when removed or reloaded,
and a reload picks up new module code.

### Fixed
- Teardown never ran. All cleanup lived in a `destroy()` method that Cinnamon
  never calls; removing the applet from a panel, or reloading it, left the old
  instance's rotation timer, `monitor-config.json` file monitor, monitor
  detection signal and poll, carousel actors and settings bindings alive. The
  cleanup now lives in `on_applet_removed_from_panel()`, the hook Cinnamon does
  call, and additionally finalizes the settings object, destroys the popup menu,
  drops queued thumbnail jobs and ignores the results of ImageMagick runs and
  folder scans that finish after removal.
- Reloading the applet ran the new `applet.js` against stale modules. Modules
  were loaded through the GJS importer (`imports.modules.*`), which caches them
  for the life of the Cinnamon process; after an upgrade a reload could fail
  with e.g. `normalizePath is not a function`. Modules are now loaded with
  Cinnamon's `require()`, which is re-evaluated on every reload.

### Changed
- `cinnamon-version` now declares 6.6 only (the tested target, Linux Mint 22.3+).
  The applet still loads on any later release; it no longer offers itself to
  Cinnamon 5.x–6.4, which were never tested.

## [0.0.2] — 2026-09-11

Bug-fix release. Every setting made in the dialog now actually reaches the applet, and
the applet no longer trips Cinnamon's "may freeze Cinnamon" warning.

### Fixed
- Settings dialog wrote to `~/.config/cinnamon/spices/<uuid>.json` — a file Cinnamon
  never reads — and passed the numeric instance id to `updateSetting`, so no General-tab
  change (favorites folder, wallpaper folder, interval, sync, detection interval) ever
  reached the applet. It now uses Cinnamon's real path
  `~/.config/cinnamon/spices/<uuid>/<uuid>.json`, preserves the schema metadata, and
  passes the uuid as the instance key for single-instance applets.
- `file://` folder URIs written by Cinnamon's native folder chooser are now decoded
  robustly in both the applet and the dialog; the favorites copy refuses non-absolute
  destinations instead of creating a literal `file:/…` directory.

- Folder scanning ran `find` synchronously on Cinnamon's main thread; it now runs
  through `Gio.Subprocess` with completion callbacks, which also removes the call
  that made *System Settings → Applets* flag the applet as potentially able to freeze
  Cinnamon. Folder names containing quotes no longer break the scan.

### Added
- Headless regression tests (`scripts/test.sh`, `tests/`) for `ImagePool`,
  `StateManager`, `Compositor`, `Utils` and `configure.py`; `scripts/package.sh` runs
  them before building.

### Changed
- `normalizePath()` / `absoluteDirOr()` moved from `applet.js` to `Utils.js`.
- Applet UUID is now `wallshift@inklikeurine` (was `wallshift@local`). Existing installs
  must remove the old applet and add the new one; settings start fresh under the new
  UUID (runtime state in `~/.local/share/wallshift/` carries over unchanged).
- Repository reorganised to the Cinnamon Spices layout (`<uuid>/files/<uuid>/`), with
  design docs consolidated under `docs/` and packaging under `scripts/`.

## [0.0.1] — 2026-09-11

First packaged release.

### Added
- Timed wallpaper rotation from local folders with `no-repeat`, `random` and
  `sequential` order modes; configurable interval (≥ 10 s).
- Multi-monitor support: per-monitor folder, scaling mode (`zoom`/`fit`/`stretch`/
  `center`/`tile`), enable switch and pause; ImageMagick spanned composite.
- Sync mode (one image on every monitor).
- Monitor detection via GDK + EDID sysfs with `monitors-changed` signal, periodic
  poll (`detection-interval-minutes`) and manual **Refresh Monitors**.
- Persistent runtime state (`~/.local/share/wallshift/state.json`): pause flags,
  current image per monitor, 100-entry history, trashed-path exclusions.
- Panel menu: Next/Previous Wallpaper, Pause All, Swap Images, per-monitor submenus
  (carousel toggle, Next/Previous Image, Pause, Favorite, Trash, Open in Viewer),
  Refresh Monitors, Open Wallpaper Folder.
- Per-monitor thumbnail carousel overlay with on-disk thumbnail cache.
- Favorites (copy to folder) and Trash (`gio trash`).
- Optional change notifications; image-count tooltip.
- `configure.py` settings dialog (GTK3 / XApp): General tab wired through DBus
  `updateSetting`, one tab per detected monitor writing `monitor-config.json`.
