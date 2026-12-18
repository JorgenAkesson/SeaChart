import { useEffect, useRef } from "react";

interface HelpDialogProps {
  onClose: () => void;
}

export function HelpDialog({ onClose }: HelpDialogProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    contentRef.current?.focus();
  }, []);

  return (
    <div className="dialog-backdrop">
      <section
        className="dialog help-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="help-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
          if (event.key === "Tab" && event.shiftKey && event.target === contentRef.current) {
            event.preventDefault();
            closeRef.current?.focus();
          } else if (event.key === "Tab" && !event.shiftKey && event.target === closeRef.current) {
            event.preventDefault();
            contentRef.current?.focus();
          }
        }}
      >
        <h2 id="help-title">SeaChart help</h2>
        <div className="help-content" ref={contentRef} tabIndex={0} aria-label="Help topics">
          <p><strong>Do not use SeaChart for navigation.</strong> Charts and positions may be inaccurate;
            routes and distance lines do not account for obstacles or safe passage.</p>

          <h3>Open and manage charts</h3>
          <p>For Internet AIS, choose <strong>Online AIS (OpenWaters)</strong> in <strong>AIS connection…</strong>.
            Anonymous personal use needs no token. The app sends the visible geographic map area to OpenWaters,
            limited to the central area within the service's allowance, but does not upload charts, GPS fixes or
            receiver data. Open a georeferenced WGS84 chart and enable AIS. Pan or zoom to update coverage.
            See <strong>Online AIS data sources</strong> inside the AIS connection modal for attribution and licenses.
            Online boats use the same symbols and details as receiver boats; older snapshot positions are not
            treated as new. Live reports update positions as they arrive, and snapshots refresh every 10 seconds.
            Online AIS works in browsers and Android with Internet access.</p>
          <p><strong>AIS debug info</strong> inside the connection modal shows fresh boats, received position
            update count, last receive time, receive interval and position report time for the saved connection.
            The dot flashes on received position updates, not snapshot requests, static data or duplicate/older
            online reports. Diagnostics reset on disconnect.</p>
          <p>Use <strong>AIS connection…</strong> in Settings to receive nearby boats from a Wi-Fi NMEA 0183
            receiver in the Android app. Join its Wi-Fi network first, then enable TCP with the receiver's host
            and port (Quark-elec defaults: 192.168.1.100:2000). Purple symbols and name/MMSI labels appear on
            georeferenced WGS84 charts. Tap a boat for its details; the next map tap closes the box.
            Details include the reported name, length and beam (width) in metres; missing or incomplete
            dimensions are unavailable until a usable static report arrives.
            For online boats, opening details looks up the selected MMSI to obtain the name, call sign,
            flag and AIS dimensions. This does not replace live positions. Lookup failures are shown
            in the popup; details from excluded sources remain unavailable.
            The app retries interrupted connections
            while visible; disconnected boats are cleared and positions expire after ten minutes.
            AIS is incomplete and may be inaccurate. It is not a collision-avoidance or navigation aid.</p>
          <p>In Settings, choose <strong>Open charts…</strong> and grant access to a parent folder.
            In the picker, select individual files or folders together. Selected folders include all
            files in their subfolders. Select a BSB catalog together with its KAP panels to include catalog
            information. Use <strong>Charts</strong> in the main menu to search, enable, disable
            or remove loaded charts. Folder-imported charts show their relative paths; a path
            may be unavailable for other charts. Browsers without folder selection open a file picker instead.
            Removing a chart does not delete the original file.</p>
          <p><strong>Chart visibility by zoom…</strong> in Settings controls automatic chart
            visibility using chart scale and the vertical map span in nautical miles. Charts
            without a valid scale are shown at every zoom and flagged in the chart list.
            Where qualifying chart outlines leave gaps, the least-detailed enabled charts fill them first.
            Manually disabled charts remain hidden. If a chart is missing, check its switch and
            the zoom visibility settings.</p>

          <h3>Move, zoom and align</h3>
          <p>Drag to pan and pinch to zoom. Double-tap to zoom in;
            on a computer, drag or use the mouse wheel. The <strong>N↑</strong> button appears
            when the chart is rotated and returns it to north-up, turning off Heads up.</p>
          <p>The bottom coordinates show the centre of the view, not necessarily the GPS
            position. The approximate scale shows nautical miles above the line and metres below.</p>

          <h3>GPS and display</h3>
          <p><strong>Enable GPS</strong> in Settings and grant location permission. A compatible
            visible WGS84 chart and a current fix are needed to plot the boat. The ◎ button
            centres the chart on an in-bounds position; <strong>Center map on GPS position</strong>
            follows subsequent fixes.</p>
          <p><strong>Heads up</strong> keeps the GPS course over ground pointing up. Course is
            movement direction, not device compass heading. The position and speed/course boxes
            can be shown or hidden independently in Settings. A dash means a reading is unavailable.</p>
          <p><strong>Enable demo GPS (Varberg)</strong> replaces device GPS with a clearly marked
            simulation until disabled. The course prediction line assumes constant speed and
            direction; it is not a planned route.</p>

          <h3>Waypoints and distance</h3>
          <p>Press and hold a visible georeferenced WGS84 chart for one second, then choose <strong>Set waypoint</strong>.
            Tap a waypoint to edit it, or press and hold, then drag to move it. In the main
            menu, <strong>Waypoints</strong> lets you search, find, edit, delete or navigate to
            saved points. Deleting a waypoint also removes it from routes.</p>
          <p>Press and hold the chart and choose <strong>Distance to here</strong> for a live distance
            from GPS; use <strong>Clear distance</strong> to remove it. Select
            <strong> Stop navigation</strong> to stop waypoint or route navigation. GPS
            uncertainty can cause a missed or incorrect arrival; watch for accuracy warnings.</p>

          <h3>Routes</h3>
          <p>Press and hold the chart and choose <strong>Create route</strong>. Select waypoint markers in
            sailing order, name the route and save it. The floating editor can be moved or
            hidden; use its controls to reorder or remove points. Open <strong>Routes</strong> in
            the main menu to start, edit or delete a saved route. A route needs at least one
            waypoint to start. Navigation advances through its waypoints and stops at the last.</p>

          <h3>Tracks and storage</h3>
          <p>Turn on <strong>Record tracks</strong> in Settings to save movement while the app
            is open and visible with a compatible chart. Device tracks are blue; demo tracks are
            dashed orange. Expand <strong>Tracks</strong> in Settings to remove all saved tracks.</p>
          <p>Charts, waypoints, routes, tracks and settings are stored locally. Clearing app data
            or uninstalling removes them. Active navigation and demo GPS do not resume after
            restart. Storage errors are shown in the app.</p>
          <p>Chart files are read for drawing only when needed on screen. Large charts can still
            require substantial memory while they are being decoded. Rendered tiles are cached
            locally to speed up repeat views, using up to 256 MiB plus database overhead.</p>

          <h3>Debug panel</h3>
          <p>The <strong>Debug panel</strong> setting shows or hides the zoom slider, enabled charts
            visible at the current zoom, GPS diagnostics, and enabled OpenWaters connection status and boat count.
            AIS errors remain beside the map; source credits are in the AIS connection modal. Tap <strong>Visible charts</strong> to expand
            or collapse the list; it starts collapsed. The GPS dot flashes for device fixes, not simulated fixes.</p>
        </div>
        <div className="dialog-actions">
          <button type="button" className="primary" ref={closeRef} onClick={onClose}>Close</button>
        </div>
      </section>
    </div>
  );
}
