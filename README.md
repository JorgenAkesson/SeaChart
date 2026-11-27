# SeaChart

Android tablet app for viewing sea charts, built with **React + TypeScript (Vite)** and packaged for Android with **Capacitor**.

## Current state

- Top bar with a ☰ menu (slide-in drawer):
  - **Download sea chart…** – enter a URL; the file is downloaded (via native HTTP, so no CORS issues).
    For a `.BSB` URL, all the KAP panels it lists are downloaded from the same folder.
  - **Open chart files…** – pick one or more chart files stored on the tablet.
  - **Start demo GPS (Varberg)** / **Stop demo GPS** – simulate a sailing position on a fictional
    loop offshore near Varberg, Sweden, at approximately eight knots. The demo is clearly marked,
    does not use GPS permission, replaces device tracking while active, and is not saved across
    app restarts. Stop it and start location tracking again to use the device's actual position.
    The route is illustrative only, not a navigable route.
  - **Close all charts**
  - **Chart visibility by zoom…** – saved automatic visibility rules based on the character
    count of the prefix before the first blank in the BSB catalog's `CHT/NA` value.
    For example, `CHT/NA=SE12 Varberg,NU=123` uses only `SE12` (four characters).
    Letters and digits both count; the name, `NU` and filename are ignored.
    Open the `.BSB` together with its KAP panels, or download the catalog. Embedded `CHT/NA`
    records in KAP files are also recognized.
    Visibility follows the **vertical map span in nautical miles**, measured from the top to
    the bottom of the canvas along a meridian, not the × zoom multiplier. Default limits:
    one-character charts are always allowed; two-character charts appear at 30 NM or less;
    three-character charts at 15 NM or less; four-character charts at 5 NM or less.
    Limits are inclusive and configurable, positive and strictly decreasing with prefix length.
    The one-character group can have a maximum NM limit instead of always being allowed.
    Previous multiplier-based settings are replaced with these defaults, preserving the
    enabled/disabled switch and notifying the user. Pan, zoom and screen-height changes update
    filtering without changing the zoom-reference bounds or manual visibility.
    Without georeferencing, only the always-allowed group qualifies for automatic visibility.
    Charts without a 1–4 character prefix followed by a name stay hidden at every
    zoom level while these rules are enabled.
    Manually hidden charts stay hidden.
  - **Remove opened charts** – expand the collapsed list in the menu to remove individual charts by name.
    The **Filter** column shows the CHT/NA prefix used for zoom visibility (for example, `SE12`),
    or `-` when no prefix is available.
    **Enabled / Disabled** shows each chart's current state; click to toggle it. Disabled charts stay loaded but are
    never shown, regardless of zoom. This choice is saved and matches the chart-list visibility checkbox.
    Enabling a chart still requires its zoom threshold to be met.
    Search by chart name (case-insensitive), select individual results or all filtered charts,
    then choose **Remove selected**. Changing the search clears the selection.
    This also removes them from the saved session, but does not delete original files on the device.
- Chart view area (full-screen canvas) that renders **BSB/KAP raster charts**:
  - **Several charts can be loaded and are drawn on top of each other**, placed by their `REF`
    points in a shared Mercator coordinate system. Each chart is clipped to its `PLY` border, so
    its margins and frame don't hide the charts beneath it.
  - Open charts, their layer order, visibility, and catalog information are saved locally and
    restored when the app is reopened. Closing a chart removes it from the saved session.
    Local storage space is required; the app reports storage errors.
  - New charts are stacked by scale (most detailed on top), and the view zooms to them.
  - **≣** button opens the chart list: show/hide, move up/down, zoom to chart (◎), chart info (i), close (✕).
  - Decoding runs in a Web Worker (a 12000×9000 chart decodes in well under a second).
  - Tiled rendering with pre-computed overview levels, so even large charts pan and zoom smoothly.
    Charts that aren't north-up (rotated `REF` points) are drawn rotated.
  - Pinch / drag (touch), mouse wheel / drag (desktop), double-tap to zoom in, plus **+ − ⤢** buttons
    (⤢ fits all visible charts).
  - A zoom slider and numeric multiplier stay synchronized with all zoom controls.
    A distance scale bar below the slider shows nautical miles (1 NM = 1852 m), adjusted
    for zoom and Mercator latitude at the map centre. It updates on pan and resize too.
    The scale is approximate and requires all visible charts to be georeferenced.
    The current **Vertical … NM** span is also displayed; this span controls chart filtering.
    1× is the scale that fits the bounds of all loaded charts to the current screen.
    Automatic visibility does not change those bounds or remove charts from the saved session.
    The chart list marks charts hidden by zoom; its checkboxes retain manual visibility choices.
  - Crosshair with the **lat/lon of the view centre**.
  - **⌖** starts or stops foreground device location tracking after permission is granted; **◎**
    centers the chart on a current position within the visible charts' bounds. A simple boat
    marks the position (blue for device GPS, orange and labeled DEMO for simulation); its centre
    identifies the position. The coordinates and reported accuracy update without automatically
    following the device.
    The bow points along the course over ground (clockwise from true north), not the device's
    compass direction. When GPS speed or course is unavailable, or the device is stationary,
    a position dot is shown instead. The demo supplies its sailing course continuously.
    A thin course line predicts one hour at the current speed and constant course, with
    distance labels in NM at 5, 15 and 30 minutes and one hour
    (0.67, 2, 4 and 8 NM in the demo).
    This is an estimate, not a planned route: it ignores future turns, wind and current changes.
    The line requires a valid speed and course, follows map zoom, and may extend off screen.
    A position outside chart bounds is reported but not plotted. The location is not saved.
    All visible charts must have usable reference points and explicitly specify the WGS84 datum;
    other or unknown datums are not transformed and block the position overlay.
    Stale or unavailable fixes are not plotted. Chart alignment is approximate; do not use the app
    for navigation.
  - Handles BSB 2/3 and NOS files, NO1-obfuscated files, files with or without a row index table,
    and some common encoder quirks (handled the same way as GDAL).
  - A chart without `REF` points can only be shown on its own (pixel coordinates).
- **`.BSB` chart catalog files** are supported. A `.BSB` lists a chart's KAP panels (base and insets)
  and chart metadata (number, edition, Notice to Mariners). Open it **together with** its KAP files
  (select all of them in the file picker; Android can't read sibling files on its own), or download
  the `.BSB` by URL. Its panels are loaded as layers, and the catalog info is shown in the chart list and info panel.

## Project layout

| Path | Purpose |
| --- | --- |
| `src/App.tsx` | App shell: top bar, menu, dialog, chart layer stack |
| `src/components/SideMenu.tsx` | Drawer menu |
| `src/components/DownloadDialog.tsx` | URL input dialog |
| `src/components/ChartView.tsx` | Canvas chart area, controls, chart list and info panels |
| `src/chart/chartFile.ts` | Open/download a chart file, format detection |
| `src/chart/chartStorage.ts` | Save and restore chart layers in local IndexedDB storage |
| `src/chart/zoomVisibility.ts` | CHT/NA-prefix-length visibility by vertical NM span and settings validation |
| `src/components/ZoomVisibilityDialog.tsx` | Configure and save zoom visibility thresholds |
| `src/chart/position.ts` | Validate GPS fixes and chart compatibility |
| `src/chart/demoPosition.ts` | Generate a fictional sailing position near Varberg |
| `src/components/useDevicePosition.ts` | Opt-in foreground device location tracking |
| `src/components/useDemoPosition.ts` | Start and stop demo position updates |
| `src/chart/bsb/bsbCatalog.ts` | `.BSB` chart catalog parser (chart info and KAP panel list) |
| `src/chart/kap/kapHeader.ts` | KAP text header parser (shared record helpers) |
| `src/chart/kap/kapDecoder.ts` | KAP raster decoder (RLE rows, index table, NO1) and overview builder |
| `src/chart/kap/kapWorker.ts` | Web Worker that runs the decoder |
| `src/chart/georef.ts` | Affine helpers, world (Mercator) ↔ lat/lon, pixel → world fit from `REF` points |
| `src/chart/ChartLayer.ts` | One chart in the stack: decoding, placement, `PLY` border clipping |
| `src/chart/ChartRenderer.ts` | Tiled canvas renderer for one chart |
| `src/chart/ChartViewport.ts` | Layer stack, canvas sizing, pan/zoom gestures, draw loop |
| `android/` | Capacitor-generated native Android project |

## Development

```powershell
npm install
npm run dev            # run in a desktop browser at http://localhost:5173
npm test               # run position validation tests
```

## Build and run on the tablet

```powershell
npm run build          # build web app into dist/
npx cap sync android   # copy dist/ into the Android project
npx cap open android   # open in Android Studio, then Run on the tablet
```

Or build the APK from the command line (requires `JAVA_HOME` pointing to a JDK 21, e.g. Android Studio's `jbr`):

```powershell
cd android
.\gradlew.bat assembleDebug
# APK: android\app\build\outputs\apk\debug\app-debug.apk
adb install -r app\build\outputs\apk\debug\app-debug.apk
```

## BSB/KAP format notes

A `.kap` file is a raster chart:

1. **Text header** – lines like `BSB/NA=...,RA=width,height`, `KNP/SC=scale,PR=MERCATOR,GD=WGS84`,
   `RGB/n,r,g,b` (palette), `REF/n,x,y,lat,lon` (georeference points), `PLY/n,lat,lon` (chart border),
   and optionally `WPX/WPY/PWX/PWY` polynomial coefficients. Continuation lines start with whitespace.
2. Header ends with `0x1A 0x00`, followed by one byte: **bit depth** (1–7 bits per pixel).
3. **Raster rows**, each: row number (variable-length 7-bit integer), then run-length encoded pixels
   – each run packs a palette color index (top bits) and a run length (remaining bits, with
   continuation bytes where bit 7 is set) – terminated by `0x00`.
4. File ends with an **index table** of 32-bit big-endian offsets to each row, plus the offset of the table.

The decoder maps row pixels to the `RGB` palette and builds downscaled overviews for zoomed-out views.
Note: some commercial charts use the encrypted BSB 4 variant, which cannot be decoded.

A `.BSB` file is a text-only catalog for one chart, e.g. `CHT/NA=name,NU=number`, `CED/SE=..,ED=date`,
`NTM/NE=..,ND=date` and one `K01/NA=panel name,TY=BASE|INSET,FN=file.KAP` line per KAP panel.
