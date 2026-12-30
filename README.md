# SeaChart By Jörgen Åkesson

Android tablet app for viewing sea charts, built with **React + TypeScript (Vite)** and packaged for Android with **Capacitor**.

## Current state

- Top bar with a ☰ menu for waypoints, routes and charts, and a ⚙ settings drawer for
  opening chart files, GPS, display, chart visibility and track controls:
  - **Help** – read the built-in guide to charts, gestures, GPS, waypoints, routes and tracks.
  - **Open charts…** – choose a parent folder, then select chart files and folders together.
  - **Convert image to chart…** – in a desktop browser, open a local image, crop the map,
    enter its top-left and bottom-left WGS84 coordinates, and save a `.kap` file. The left
    longitudes must match; remaining corners are calculated assuming north-up Mercator projection
    and square pixels. Use only images you
    have permission to convert; source metadata and attribution are not retained. The selected
    area keeps its full pixel resolution. KAP uses at most 127 opaque colours; the converter
    chooses a palette from the image and blends transparency with white. Browser and device
    memory can limit the image sizes that can be converted. Image labels and depth
    markings remain pixels, not independently selectable chart data. Positioning depends on the
    manually entered coordinates and assumptions above. It is not for navigation.
    Supported browsers show a save-file picker; other browsers request a download and use their
    download settings. This feature is not supported in the Android app.
  - **AIS connection…** – choose a local TCP receiver or **Online AIS (OpenWaters)**.
    Local TCP remains the default. Online AIS uses the anonymous personal-use WebSocket API at
    `wss://ais.openwaters.io/v1/stream`, without an account or token, on Android and browsers.
    Open a georeferenced WGS84 chart and enable AIS to subscribe to its visible map area; pan or
    zoom to update that subscription on the same socket. Rotated views and date-line crossings
    are supported. Coverage is capped to the central area within 100 square degrees, or the
    service's smaller advertised limit. Connection status and boat count appear in the map's
    **Debug panel**, including any limited coverage. Errors remain visible
    beside the map even when the debug panel is hidden. Source credits are in the AIS connection modal.
    The service receives the subscribed geographic area and your network address, not chart
    files, GPS fixes, or local NMEA. No receiver data is uploaded and targets are kept only in memory.
    Live position reports update boats immediately. A fresh snapshot is requested every 10 seconds
    on the same WebSocket to recover missed updates without clearing the current boats.
    **AIS debug info** in the connection modal shows fresh boat count, received position updates,
    receive time/interval and report time. Its GPS-style dot flashes on accepted position updates,
    not refresh requests, static messages or duplicate/older online reports. Diagnostics reset on disconnect.
    Snapshots and live reports retain original position timestamps; older replayed positions
    and static messages cannot refresh a stale position. Improbable large jumps are rejected.
    Boat details show the AIS name, length and beam (width) in metres when static reports provide them.
    Opening an online boat's details also requests `/v1/vessels/{mmsi}` to fill in its name, call sign,
    flag and AIS dimensions. Only the selected MMSI is sent; closing the popup cancels the lookup.
    Lookup errors are shown in the popup, and its positions still come only from the live stream.
    Older static snapshots can fill missing metadata without refreshing or rewinding the position.
    The same source exclusion applies to vessel-detail lookups.
    Missing, incomplete or capped dimensions show as unavailable; auxiliary craft mother-ship identifiers
    are not treated as dimensions.
    Connection failures use 10–60 second retry backoff; service/policy errors stop retries until
    settings are saved again. Backgrounding, disabling, changing sources or disconnecting clears
    online boats. Online coverage may be incomplete and anonymous access is non-commercial only.
    **Online AIS data sources** in the AIS connection modal links the provider and upstream licenses.
    The `aisstream` upstream is excluded because no reuse terms are published.
    See the [OpenWaters API](https://openwaters.io/api/ais/#quick-start) and
    [licenses and attribution](https://openwaters.io/ais/faq/license/).
    For a local TCP NMEA 0183 receiver (Android only):
    First join the receiver's Wi-Fi network using Android settings. The default host is
    `192.168.1.100` and port is `2000`, as in the
    [Quark-elec setup guide](https://www.quark-elec.com/qa-wifi-connection-troubleshooting/).
    On a router network, enter the address assigned to the receiver. AIS is disabled by default;
    enabled connections run while the app is visible and retry every three seconds after failure.
    The socket uses the Wi-Fi network, including networks without Internet access.
    Purple course-oriented symbols (circles when course is unknown) and name/MMSI labels show received
    boats on compatible georeferenced WGS84 charts. Tap a symbol for name, MMSI, speed in knots,
    true course, and last position time. The next map tap closes the AIS details without selecting
    another boat or zooming; dragging does not close them. All received boats in the map view are shown, without a
    distance filter. No AIS-catcher Internet feed is contacted, and no NMEA data is transmitted.
    Position messages 1/2/3, 18/19, and 27 and vessel names from 5/19/24 are supported, including
    checksummed multipart sentences. Own-vessel VDO and other message types are ignored.
    Invalid AIS data and connection errors are reported. Boats clear on disconnect/backgrounding;
    positions expire after ten minutes without a position update. At most 2,000 targets are retained.
    Browsers cannot open raw TCP sockets and report this limitation.
    **AIS may be incomplete, delayed, or inaccurate. Do not use SeaChart for navigation or collision avoidance.**
  - **Enable demo GPS (Varberg)** – a checkbox to simulate a sailing position on a fictional
    loop offshore near Varberg, Sweden, at approximately eight knots. When navigating to a waypoint,
    the simulated boat steers toward it with slight course variations. On arrival or when navigation
    stops, it continues sailing from its current position. The demo is clearly marked,
    does not use GPS permission, replaces device tracking while enabled, and is not saved across
    app restarts. Disabling it resumes device tracking if **Enable GPS** is on in Settings.
    The route is illustrative only, not a navigable route.
  - **Center map on GPS position** follows each current GPS/demo fix, keeping the boat at the
    map centre without changing zoom, including outside chart coverage. Dragging remains available;
    the next position update recentres the map. Active map gestures finish before GPS view
    changes resume on a subsequent update.
  - **Heads up (GPS direction up)** rotates charts, routes, tracks and markers so GPS course over
    ground points upwards. Touch selection, waypoint dragging and zoom use the rotated map.
    Labels and controls remain readable. Without a valid course, the last valid direction is kept;
    before the first valid course the map is north-up. This uses GPS movement direction, not a compass.
    Both view settings are independent, saved across restarts and off by default. Without a current
    compatible GPS/demo fix the map does not automatically centre; disabling heads up restores north-up.
    When the chart is rotated, **Align north up** returns it to north-up and also turns off heads up.
    If disabling heads up cannot be saved, alignment is not applied and the error is shown.
  - **Show GPS position** and **Show GPS speed and course** independently control those readouts.
    Both are shown by default and the choices are saved across restarts. Hiding them does not
    disable GPS, the boat, navigation or accuracy warnings.
  - **Waypoints** – expand the menu section to view saved waypoints, edit their names and
    latitude/longitude in decimal degrees, or delete them. Search by name or number, select
    individual results or all filtered results, and delete selected points. Changing the
    search clears the selection. To create one, press and hold a position on a visible,
    georeferenced WGS84 chart, choose **Set waypoint**, then save the proposed name and coordinates.
    Small purple markers show each waypoint's name; tap or click a marker to edit it.
    **Remove waypoint** in the edit dialog deletes the saved waypoint and its references from all routes.
    **Find** centers the chart on a waypoint without changing the zoom, including when it lies
    outside the opened charts. A visible georeferenced WGS84 chart is required.
    Deleting points leaves gaps
    and numbers are not reused, even after deleting every point. Waypoints persist separately
    from charts, survive app restarts and closing charts, and move correctly with map pan/zoom.
    Failed saves are reported and do not change the stored list or map. If saved waypoint
    data cannot be loaded, changes are disabled to avoid overwriting it.
    **Navigate** selects one waypoint and displays a dashed line labeled with the true rhumb-line
    bearing and distance from the current position (for example, `3°T 2.705 NM`, where `T`
    means true). In the create or edit dialog, **Save and navigate** saves the waypoint before
    starting navigation. A failed save leaves the dialog open and does not change navigation.
    Start location tracking or demo GPS separately; without
    a current fix the active selection waits. Stop it using **Stop navigation**, or select another
    waypoint. Navigation stops when the reported position reaches 0.005 NM
    (9.26 m), or when the target is deleted, and does not resume after an app restart. GPS uncertainty can exceed
    that radius and cause an incorrect or missed arrival; an accuracy warning is shown when it
    does. This display does not account for obstacles or chart errors and must not be used for navigation.
  - Press and hold the chart and choose **Distance to here** to show a line and live rhumb-line
    distance from the current GPS position. It waits for a position if GPS is unavailable;
    Press and hold the chart again or use **Clear distance** to remove it. This measurement is independent of waypoint navigation,
    is not saved across app restarts, and is not for navigation.
    The chart options menu opens after holding for one second; dismiss it by tapping outside or pressing Escape.
  - **Chart visibility by zoom…** – saved automatic visibility rules use the KAP header's
    `KNP/SC` scale denominator, not filenames or chart-name prefixes. Default bands:
    denominators at least 1,000,000 are always allowed; at least 200,000 appear at 30 NM
    or less; at least 50,000 at 15 NM or less; smaller denominators at 5 NM or less.
    For example, `L8-104-48-24-48_8.kap` with `SC=1470749` is an overview chart.
    Scale thresholds and maximum vertical spans are editable, positive and strictly decreasing.
    Band boundaries and NM limits are inclusive.
    Visibility follows the **vertical map span in nautical miles**, not the × zoom multiplier.
    Pan, zoom and screen-height changes update filtering without changing the zoom-reference
    bounds or manual visibility. Charts with missing, nonpositive or nonfinite scales are
    allowed at all zoom levels and flagged in the chart list for manual review.
    Where qualifying chart outlines leave the view uncovered, enabled charts with the largest
    scale denominators fill those areas, followed by more detailed charts if needed. The fallback
    uses chart outlines rather than transparent gaps within them. Without georeferencing, only
    overview charts and charts without a valid scale qualify unless this fallback is needed.
    Manually disabled charts remain hidden in every case.
    Older name-based and multiplier settings are replaced with these scale defaults, preserving
    the enabled/disabled switch and notifying the user.
  - **Debug panel** – show or hide the zoom slider, its Zoom and Vertical readouts, and
    the enabled charts visible at the current zoom. The visible-chart list starts collapsed;
    tap its heading to expand or collapse it.
    The setting is saved between app restarts and is enabled by default. Pinch, mouse-wheel,
    and double-tap zoom and the distance scale remain available. A dot beside the Vertical readout briefly flashes
    green for each valid device GPS position update; simulated demo updates do not flash it.
    While device tracking is active, the panel also shows the requested interval, last raw
    callback time and result, callback gap, and fix age when received. These diagnostics stay
    on the device and reset when tracking stops.
  - **Routes** – expand this section in the side menu, alongside Waypoints and Charts,
    to view saved routes and **Start**, **Edit**, or **Delete** them.
    To create one, press and hold a georeferenced WGS84 chart and choose **Create route** below
    **Distance to here**. Creating or editing opens a floating, movable editor that leaves
    the map interactive. Drag its title bar (or focus it and use the arrow keys) to move it
    out of the way. You can also use **Hide editor** and **Show route editor** without losing
    draft changes.
    Tap waypoint markers in sailing order; selected markers are highlighted
    and numbered. Tap again to remove a selection, or use **Up**, **Down**, and **Remove** in
    the route editor. Press and hold the map and choose **New waypoint for route**, then **Save and add to
    route** to create and include a waypoint. Name and save the route; Cancel discards route edits
    but keeps any newly saved waypoints.
    Routes reference shared waypoints: deleting a route or removing one of its members never
    deletes the waypoint itself. Deleting a waypoint removes it from every route in the same
    storage transaction. Empty routes remain editable, but Start is disabled.
    Start selects the first waypoint and replaces any current navigation. Device GPS is enabled
    by default; if disabled, enable it in Settings or start demo GPS. The status shows the route name and waypoint progress.
    Route names are followed by their total length in NM: the sum of consecutive waypoint legs,
    without closing the route back to its start. The editor updates this length as you change
    the draft. Active navigation also shows the distance to the next waypoint and to the route end
    (current position to the target, plus all subsequent legs). Distances use the same shortest
    rhumb-line calculation as waypoint navigation. Without a current GPS/demo fix, total length
    remains visible but live remaining distances are unavailable. Saved waypoint or route edits
    recalculate the readings; total length does not include travel from the boat to the first waypoint.
    A thin line joins all waypoints in the active route in sailing order, including completed
    legs. It updates when route or waypoint changes are saved and disappears when route
    navigation ends; the existing current-target navigation line remains separate.
    During route navigation, **Edit route** beside **Stop navigation** opens that route's
    floating editor without stopping navigation. Reopening it keeps any unsaved changes;
    a draft for another route must be saved or cancelled first.
    **Start route** in the editor saves the draft and starts navigation at its first waypoint.
    It is disabled until the route has a name and at least one waypoint. A failed save keeps the
    editor open without starting navigation; **Save route** still saves without starting over.
    Reported arrival within the existing 0.005 NM (9.26 m) radius selects the next waypoint,
    at most once per fresh fix. Reaching the final waypoint stops navigation and displays a
    persistent completion message until dismissed. GPS uncertainty can cause incorrect or missed
    arrivals; the existing accuracy warning still applies.
    Edits to an active route keep its current target if it remains included. Removing or deleting
    that target selects the next surviving waypoint from the previous order; if none remains,
    navigation stops without claiming completion. Deleting the active route also stops navigation.
    Saved routes survive restarts; active navigation does not. Storage failures are reported without
    applying unsaved changes. Routes do not check obstacles, chart errors, or safe passage and must
    not be used for navigation.
  - **Tracks** – in settings, enable **Record tracks** below **Chart visibility by zoom**,
    to save device GPS and demo
    movement while the app is open and visible, with a compatible WGS84 chart shown.
    Device GPS is enabled by default; enable it in Settings if disabled, or start demo GPS.
    Recording is off by default; the setting is saved
    between restarts. Device tracks are solid blue and demo tracks are dashed orange.
    Saved tracks stay visible when recording is off and survive app restarts until you use
    **Remove all tracks** and confirm. Removal does not delete waypoints or routes; if recording
    is enabled, the next position begins a new track. GPS/demo changes, tracking restarts,
    foreground interruptions, and gaps longer than 30 seconds start separate paths rather
    than drawing lines across missing movement. Duplicate or older fixes are not appended.
    A storage failure stops recording with an explicit error and preserves previously saved
    points; turn recording off and on to retry. Clearing browser/app data or uninstalling the
    app also removes its locally saved data. Tracks do not establish safe passage.
  - **Move waypoints** – press and hold a marker for half a second, then drag it and release.
    The marker previews the move without panning the chart. Release saves the new coordinates
    automatically, including for every route that shares that waypoint; its name and number
    stay unchanged. A cancelled gesture or failed save keeps the old position and save failures
    are shown on the map. A normal drag still pans; quick taps and pinch zoom remain available.
  - **Charts** – expand the collapsed list in the menu to remove individual charts by name.
    The on/off switch shows each chart's enabled state; click to toggle it. Disabled charts stay loaded but are
    never shown, regardless of zoom. This choice is saved and matches the chart-list visibility checkbox.
    Enabling a chart still requires its zoom threshold to be met.
    Search by chart name (case-insensitive), select individual results or all filtered charts,
    then choose **Remove selected**. Changing the search clears the selection.
    Long lists show 100 charts at a time; **Show more charts** reveals additional entries.
    Selecting all filtered charts includes entries not yet shown.
    The debug panel's visible-chart list also shows 100 entries at a time.
    Removing all loaded charts cancels any chart imports still in progress.
    This also removes them from the saved session, but does not delete original files on the device.
    Imports through the combined picker show each chart's path relative to the parent folder's
    parent. Older charts or files selected directly may show **Path unavailable**;
    reimporting them can add the path.
- Chart view area (full-screen canvas) that renders **BSB/KAP raster charts**:
  - **Several charts can be loaded and are drawn on top of each other**, placed by their `REF`
    points in a shared Mercator coordinate system. Each chart is clipped to its `PLY` border, so
    its margins and frame don't hide the charts beneath it.
  - Open charts, their layer order, visibility, and catalog information are saved locally and
    restored when the app is reopened. Closing a chart removes it from the saved session.
    Local storage space is required; the app reports storage errors.
    The map centre and zoom are also restored, rather than fitting the charts on every launch.
    The view is saved while navigating and when backgrounding/closing the app. A changed
    screen size keeps the same centre and chart magnification, showing more or less area.
    New charts still adjust the view normally. With no saved view (or an
    incompatible view), charts are fitted. View-storage failures are reported.
  - New charts are stacked by scale (most detailed on top), and the view zooms to them.
  - Manage charts through **Charts** in the ☰ menu; there is no Charts button on the map.
  - In Settings, **Open charts…** first requests access to a parent folder, then lets you
    select files and folders together; selecting a
    folder includes its files and all nested files. Unsupported files are reported. Browsers
    without folder selection can still select individual files; browsers do not expose empty
    folders to the picker.
  - Chart pixels are decoded on demand in a single background worker. Hidden and off-screen
    charts do not trigger decoding, and obsolete requests are cancelled when the view changes.
    Compressed chart files remain saved; no charts are automatically removed.
  - All charts share a 32 MiB rendered-tile cache, rather than retaining a full decoded raster
    and separate cache for every chart. Compressed rows are read into a single-row scratch buffer,
    preserving full-resolution detail without allocating a whole-chart image. Small overview tiles
    provide coverage while detail loads. If the view exceeds the cache budget, upper layers get
    detail first; panning or zooming loads the newly needed tiles automatically.
    Rendered tiles are also cached locally in the background, using at most 256 MiB of tile
    data (plus database overhead). Older tiles are evicted as needed; removing a chart also
    removes its cached tiles. Cached views can be reused after restarting the app. A cache error
    is reported and charts continue to be decoded without it.
    If chart decoding fails, the chart remains in the list and saved session; reload the app to
    retry. Worker errors without details can be investigated in the browser console.
    Imports read chart headers one file at a time; compressed charts are kept as file-backed
    blobs and read into the decoder only when needed on screen. Folder imports on Android first
    copy each selected file into a browser blob. Previously saved chart bytes are converted to
    blobs when restored. The browser manages blob storage, so this is not a hard
    total-memory limit: the current compressed chart, screen canvas, worker scratch space,
    and browser/GPU overhead also use memory.
    Charts that aren't north-up (rotated `REF` points) are drawn rotated.
  - Pinch / drag (touch), mouse wheel / drag (desktop), and double-tap to zoom in.
    The map has no zoom-in, zoom-out, or fit-all buttons.
  - A zoom slider and numeric multiplier stay synchronized with all zoom controls.
    A distance scale bar at the bottom beside the view-centre position shows nautical miles above the line and metres below
    (1 NM = 1852 m), adjusted
    for zoom and Mercator latitude at the map centre. It updates on pan and resize too.
    The position and scale backgrounds are fully transparent, leaving the chart visible behind them.
    On Android, the scale and view-centre coordinates share a full-width bottom bar above
    the system navigation area, with the map buttons and debug panel positioned above it.
    The scale is approximate and requires all visible charts to be georeferenced.
    The current **Vertical … NM** span is also displayed; this span controls chart filtering.
    1× is the scale that fits the bounds of all loaded charts to the current screen.
    Automatic visibility does not change those bounds or remove charts from the saved session.
    The chart list marks charts hidden by zoom; its checkboxes retain manual visibility choices.
  - Crosshair with the **lat/lon of the view centre**.
  - **Enable GPS** in Settings is on by default and saved between restarts. Device tracking
    starts automatically when a compatible visible chart is available and permission is granted.
    Disable the setting to stop device tracking. Demo GPS temporarily replaces device GPS;
    stopping demo restores the configured GPS setting. There is no GPS start/stop button on the map. **◎** at the top-right
    centers the chart on a current position within the visible charts' bounds. A simple boat
    marks the position (blue for device GPS, orange and labeled DEMO for simulation); its centre
    identifies the position. The coordinates update without automatically
    following the device. On Android the app requests a new fix every two seconds while in the
    foreground. Actual updates depend on the device and GPS signal, and frequent updates use battery.
    The bow points along the GPS-reported course over ground (clockwise from true north), not
    the device's compass direction. If GPS course is unavailable, the compass heading is not
    substituted. When GPS speed or course is unavailable, or the device is stationary,
    a position dot is shown instead. The demo supplies its sailing course continuously.
    A separate box beside the GPS position shows the true course over ground (COG) and speed over
    ground (SOG) in knots. Active navigation shows the same heading and speed separately from the bearing to
    the waypoint. An unavailable reading is shown as `—`.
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
  (select all of them in the file picker; Android can't read sibling files on its own). Its panels
  are loaded as layers, and the catalog info is shown in the chart list and info panel.

## Project layout

| Path                                      | Purpose                                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------------- |
| `src/App.tsx`                             | App shell: top bar, menu, chart layer stack                                     |
| `src/components/SideMenu.tsx`             | Drawer menu                                                                     |
| `src/components/ChartView.tsx`            | Canvas chart area, controls, chart list and info panels                         |
| `src/chart/chartFile.ts`                  | Load chart files and detect their format                                        |
| `src/chart/chartStorage.ts`               | Save and restore chart layers in local IndexedDB storage                        |
| `src/chart/mapViewStorage.ts`             | Save and restore map centre and magnification in local storage                  |
| `src/chart/zoomVisibility.ts`             | Scale-based visibility by vertical NM span and settings validation             |
| `src/components/ZoomVisibilityDialog.tsx` | Configure and save zoom visibility thresholds                                   |
| `src/chart/waypoints.ts`                  | Waypoint data, validation and permanent numbering                               |
| `src/components/WaypointsDialog.tsx`      | Create and edit saved waypoints                                                 |
| `src/chart/position.ts`                   | Validate GPS fixes and chart compatibility                                      |
| `src/chart/demoPosition.ts`               | Generate a fictional sailing position near Varberg                              |
| `src/components/useDevicePosition.ts`     | Opt-in foreground device location tracking                                      |
| `src/components/useDemoPosition.ts`       | Start and stop demo position updates                                            |
| `src/chart/bsb/bsbCatalog.ts`             | `.BSB` chart catalog parser (chart info and KAP panel list)                     |
| `src/chart/kap/kapHeader.ts`              | KAP text header parser (shared record helpers)                                  |
| `src/chart/kap/kapDecoder.ts`             | KAP row reader and on-demand raster tiles (RLE rows, index table, NO1)          |
| `src/chart/kap/kapWorker.ts`              | Web Worker that runs the decoder                                                |
| `src/chart/georef.ts`                     | Affine helpers, world (Mercator) ↔ lat/lon, pixel → world fit from `REF` points |
| `src/chart/ChartLayer.ts`                 | One chart in the stack: decoding, placement, `PLY` border clipping              |
| `src/chart/ChartTileCache.ts`             | Shared bounded tile cache, decode queue, cancellation and worker lifecycle      |
| `src/chart/ChartRenderer.ts`              | Tiled canvas renderer for one chart                                             |
| `src/chart/ChartViewport.ts`              | Layer stack, canvas sizing, pan/zoom gestures, draw loop                        |
| `android/`                                | Capacitor-generated native Android project                                      |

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

The decoder reads compressed rows and maps pixels through the `RGB` palette to produce only requested
tiles, averaging source pixels for zoomed-out views without retaining whole-chart rasters.
Note: some commercial charts use the encrypted BSB 4 variant, which cannot be decoded.

A `.BSB` file is a text-only catalog for one chart, e.g. `CHT/NA=name,NU=number`, `CED/SE=..,ED=date`,
`NTM/NE=..,ND=date` and one `K01/NA=panel name,TY=BASE|INSET,FN=file.KAP` line per KAP panel.
