import { useEffect, useMemo, useRef, useState } from "react";
import { chartTitle, type ChartFile } from "../chart/chartFile";
import { isGeoreferenced, type LayerSpec } from "../chart/ChartLayer";
import { ChartViewport, type ZoomState } from "../chart/ChartViewport";
import { formatLatLon, worldToLatLon, type NauticalScaleBar } from "../chart/georef";
import {
  positionChartError,
  validPosition,
  type PositionMode,
} from "../chart/position";
import { useDevicePosition } from "./useDevicePosition";
import { useDemoPosition } from "./useDemoPosition";
import { chartAllowedAtSpan, type ZoomVisibilitySettings } from "../chart/zoomVisibility";

interface ChartViewProps {
  /** Chart layers, bottom to top. */
  layers: LayerSpec[];
  onLayersChange: (layers: LayerSpec[]) => void;
  onLayerError: (id: string, message: string) => void;
  positionMode: PositionMode;
  onPositionModeChange: (mode: PositionMode) => void;
  zoomVisibility: ZoomVisibilitySettings;
}

type Panel =
  | { kind: "none" }
  | { kind: "layers" }
  | { kind: "info"; id: string };

export function ChartView({
  layers,
  onLayersChange,
  onLayerError,
  positionMode,
  onPositionModeChange,
  zoomVisibility,
}: ChartViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const positionRef = useRef<HTMLSpanElement>(null);
  const viewportRef = useRef<ChartViewport | null>(null);
  const errorRef = useRef(onLayerError);

  /** Decode time per ready layer id. */
  const [decoded, setDecoded] = useState<Record<string, number>>({});
  const [panel, setPanel] = useState<Panel>({ kind: "none" });
  const [positionInBounds, setPositionInBounds] = useState(false);
  const [zoom, setZoom] = useState<ZoomState>({ factor: 1, min: 0.5, max: 1 });
  const [scaleBar, setScaleBar] = useState<NauticalScaleBar>();
  const effectiveLayers = useMemo(() => layers.map((layer) => ({
    ...layer,
    visible: layer.visible && chartAllowedAtSpan(layer.chart, zoom.verticalNm, zoomVisibility),
  })), [layers, zoom.verticalNm, zoomVisibility]);
  const chartError = positionChartError(effectiveLayers);
  const {
    position: devicePosition,
    error: positionError,
    foreground,
  } = useDevicePosition(positionMode === "device" && !chartError);
  const demo = useDemoPosition(positionMode === "demo");
  const position =
    positionMode === "demo"
      ? demo
      : positionMode === "device"
        ? devicePosition
        : undefined;
  const tracking = positionMode !== "off";

  useEffect(() => {
    errorRef.current = onLayerError;
  }, [onLayerError]);

  useEffect(() => {
    const viewport = new ChartViewport(
      canvasRef.current!,
      containerRef.current!,
    );
    viewport.onDraw = (center, geo, nextZoom, nextScaleBar) => {
      setZoom((current) => current.factor === nextZoom.factor && current.min === nextZoom.min && current.max === nextZoom.max &&
        current.verticalNm === nextZoom.verticalNm
        ? current : nextZoom);
      setScaleBar((current) => current?.width === nextScaleBar?.width && current?.nauticalMiles === nextScaleBar?.nauticalMiles
        ? current : nextScaleBar);
      if (!positionRef.current) return;
      const pos = worldToLatLon(center.x, center.y);
      positionRef.current.textContent = geo
        ? formatLatLon(pos.lat, pos.lon)
        : `x ${Math.round(center.x)}  y ${Math.round(center.y)}`;
    };
    viewport.onLayerReady = (id, ms) => setDecoded((d) => ({ ...d, [id]: ms }));
    viewport.onLayerError = (id, message) => errorRef.current(id, message);
    viewportRef.current = viewport;
    return () => {
      viewport.destroy();
      viewportRef.current = null;
    };
  }, []);

  useEffect(() => {
    viewportRef.current?.setZoomVisibility(zoomVisibility);
  }, [zoomVisibility]);

  useEffect(() => {
    viewportRef.current?.setLayers(layers);
  }, [layers]);

  useEffect(() => {
    const fix =
      tracking &&
      foreground &&
      !chartError &&
      position &&
      validPosition(position)
        ? position
        : undefined;
    setPositionInBounds(
      viewportRef.current?.setPosition(fix, positionMode === "demo") ?? false,
    );
  }, [layers, tracking, foreground, chartError, position, positionMode, zoom.verticalNm, zoomVisibility]);

  const readyCount = layers.filter((l) => decoded[l.id] !== undefined).length;
  const decodingCount = layers.length - readyCount;
  const geo = layers.some((l) => isGeoreferenced(l.chart));
  const infoLayer =
    panel.kind === "info" ? layers.find((l) => l.id === panel.id) : undefined;
  const showLayers =
    panel.kind === "layers" || (panel.kind === "info" && !infoLayer);

  const update = (id: string, change: (l: LayerSpec) => LayerSpec | null) =>
    onLayersChange(
      layers.flatMap((l) => (l.id === id ? (change(l) ?? []) : [l])),
    );
  const move = (id: string, delta: number) => {
    const i = layers.findIndex((l) => l.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= layers.length) return;
    const next = [...layers];
    [next[i], next[j]] = [next[j], next[i]];
    onLayersChange(next);
  };

  return (
    <div className="chart-view" ref={containerRef}>
      <canvas ref={canvasRef} className="chart-canvas" />

      {layers.length === 0 && (
        <div className="chart-overlay">
          <p>
            No chart loaded. Open the menu ☰ to download or open sea charts.
          </p>
        </div>
      )}
      {layers.length > 0 && readyCount === 0 && (
        <div className="chart-overlay">
          <div className="chart-message">
            <div className="spinner" />
            Decoding chart…
          </div>
        </div>
      )}
      {layers.length > 0 && readyCount > 0 && !effectiveLayers.some((layer) => layer.visible) && (
        <div className="chart-overlay">
          <p>No charts visible. Zoom in, adjust chart visibility settings, or show charts in the chart list.</p>
        </div>
      )}
      {readyCount > 0 && decodingCount > 0 && (
        <div className="chart-pill">
          <div className="spinner small" />
          Decoding {decodingCount} chart{decodingCount > 1 ? "s" : ""}…
        </div>
      )}

      {layers.length > 0 && (
        <>
          <label className="chart-zoom">
            <span>Zoom {zoom.factor.toFixed(2)}×</span>
            <input
              type="range"
              aria-label="Map zoom"
              aria-valuetext={`${zoom.factor.toFixed(2)} times`}
              min={Math.log2(Math.min(zoom.min, zoom.factor))}
              max={Math.log2(Math.max(zoom.max, zoom.factor))}
              step="any"
              value={Math.log2(zoom.factor)}
              onChange={(event) => viewportRef.current?.setZoomFactor(2 ** Number(event.target.value))}
            />
            {zoom.verticalNm !== undefined && <span>Vertical {zoom.verticalNm.toFixed(2)} NM</span>}
            {scaleBar ? (
              <span
                className="chart-nm-scale"
                style={{ width: scaleBar.width }}
                role="img"
                aria-label={`Map scale: ${Number(scaleBar.nauticalMiles.toPrecision(6))} nautical miles at map centre`}
                title="Approximate ground distance at the map centre"
              >
                <span className="chart-nm-scale-labels">
                  <span>0</span>
                  <span>{Number(scaleBar.nauticalMiles.toPrecision(6))} NM</span>
                </span>
                <span className="chart-nm-scale-line" />
              </span>
            ) : effectiveLayers.some((layer) => layer.visible) && (
              <span className="chart-nm-scale-unavailable">NM scale unavailable (no georeference)</span>
            )}
          </label>
          {geo && <div className="crosshair" />}
          <div className="chart-status">
            <span ref={positionRef} />
          </div>
        </>
      )}
      {(layers.length > 0 || tracking) && (
        <div className="chart-controls">
          <button
            aria-label={
              positionMode === "demo"
                ? "Stop demo GPS"
                : tracking
                  ? "Stop location tracking"
                  : "Start location tracking"
            }
            aria-pressed={tracking}
            className={tracking ? "active" : ""}
            onClick={() => onPositionModeChange(tracking ? "off" : "device")}
          >
            ⌖
          </button>
          {tracking && layers.length > 0 && (
            <button
              aria-label="Center on my position"
              disabled={
                !positionInBounds ||
                !!chartError ||
                !position ||
                !validPosition(position)
              }
              onClick={() => viewportRef.current?.centerPosition()}
            >
              ◎
            </button>
          )}
          {layers.length > 0 && (
            <>
              <button
                aria-label="Zoom in"
                onClick={() => viewportRef.current?.zoomCenter(1.5)}
              >
                +
              </button>
              <button
                aria-label="Zoom out"
                onClick={() => viewportRef.current?.zoomCenter(1 / 1.5)}
              >
                −
              </button>
              <button
                aria-label="Fit charts to view"
                onClick={() => viewportRef.current?.fit()}
              >
                ⤢
              </button>
              <button
                aria-label="Chart layers"
                className={panel.kind !== "none" ? "active" : ""}
                onClick={() =>
                  setPanel(
                    panel.kind === "none"
                      ? { kind: "layers" }
                      : { kind: "none" },
                  )
                }
              >
                ≣
                {layers.length > 1 && (
                  <span className="badge">{layers.length}</span>
                )}
              </button>
            </>
          )}
        </div>
      )}

      {tracking && (
        <div
          className={`location-status${positionMode === "demo" ? " demo-status" : ""}`}
          role="status"
          aria-live="polite"
        >
          {positionMode === "demo" ? (
            <>
              <strong>DEMO GPS — simulated position near Varberg</strong>
              <div>
                {position && validPosition(position)
                  ? `${formatLatLon(position.latitude, position.longitude)} · 8 knots${!chartError && !positionInBounds ? " · outside chart bounds" : ""}`
                  : "Waiting for simulated position…"}
              </div>
              {chartError && <div>{chartError}</div>}
            </>
          ) : (
            (chartError ??
            (!foreground
              ? "Location tracking paused while the app is in the background."
              : (positionError ??
                (position && validPosition(position)
                  ? `${formatLatLon(position.latitude, position.longitude)} · accuracy ±${Math.ceil(position.accuracy)} m${positionInBounds ? "" : " · outside chart bounds"}`
                  : "Waiting for a current location…"))))
          )}
          <div>Chart alignment is approximate; not for navigation.</div>
        </div>
      )}

      {layers.length > 0 && showLayers && (
        <div className="chart-panel layer-panel">
          <h3>Charts</h3>
          <p className="hint">The top of the list is drawn on top.</p>
          <ul>
            {[...layers].reverse().map((layer, i) => {
              const ready = decoded[layer.id] !== undefined;
              const scale = layer.chart.kap?.scale;
              const hiddenByZoom = !chartAllowedAtSpan(layer.chart, zoom.verticalNm, zoomVisibility);
              return (
                <li
                  key={layer.id}
                  className={layer.visible && !hiddenByZoom ? "" : "hidden-layer"}
                >
                  <label className="layer-toggle">
                    <input
                      type="checkbox"
                      checked={layer.visible}
                      onChange={() =>
                        update(layer.id, (l) => ({ ...l, visible: !l.visible }))
                      }
                    />
                    <span className="layer-text">
                      <span className="layer-name">
                        {chartTitle(layer.chart)}
                      </span>
                      <span className="layer-meta">
                        {scale
                          ? `1:${scale.toLocaleString()}`
                          : layer.chart.fileName}
                        {layer.chart.catalog?.chart.number &&
                          ` · chart ${layer.chart.catalog.chart.number}`}
                        {layer.chart.catalog?.panel.type &&
                          ` · ${layer.chart.catalog.panel.type.toLowerCase()}`}
                        {!ready && " · decoding…"}
                        {layer.visible && hiddenByZoom && " · hidden by zoom"}
                      </span>
                    </span>
                  </label>
                  <div className="layer-actions">
                    <button
                      aria-label="Zoom to chart"
                      onClick={() => viewportRef.current?.fitLayer(layer.id)}
                    >
                      ◎
                    </button>
                    <button
                      aria-label="Move up"
                      disabled={i === 0}
                      onClick={() => move(layer.id, 1)}
                    >
                      ▲
                    </button>
                    <button
                      aria-label="Move down"
                      disabled={i === layers.length - 1}
                      onClick={() => move(layer.id, -1)}
                    >
                      ▼
                    </button>
                    <button
                      aria-label="Chart information"
                      onClick={() => setPanel({ kind: "info", id: layer.id })}
                    >
                      i
                    </button>
                    <button
                      aria-label="Close chart"
                      onClick={() => update(layer.id, () => null)}
                    >
                      ✕
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {infoLayer && (
        <ChartInfo
          chart={infoLayer.chart}
          decodeMs={decoded[infoLayer.id]}
          onBack={() => setPanel({ kind: "layers" })}
        />
      )}
    </div>
  );
}

function ChartInfo({
  chart,
  decodeMs,
  onBack,
}: {
  chart: ChartFile;
  decodeMs?: number;
  onBack: () => void;
}) {
  const kap = chart.kap;
  const catalog = chart.catalog;
  return (
    <div className="chart-panel chart-info">
      <button className="back-button" onClick={onBack}>
        ‹ Charts
      </button>
      <h3>{chartTitle(chart)}</h3>
      <table>
        <tbody>
          {catalog && (
            <>
              <tr>
                <th>Chart</th>
                <td>
                  {[catalog.chart.number, catalog.chart.name]
                    .filter(Boolean)
                    .join(" – ")}
                </td>
              </tr>
              <tr>
                <th>Panel</th>
                <td>
                  {[
                    `K${String(catalog.panel.index).padStart(2, "0")}`,
                    catalog.panel.type,
                  ]
                    .filter(Boolean)
                    .join(" ")}
                </td>
              </tr>
              {catalog.chart.classification && (
                <tr>
                  <th>Type</th>
                  <td>{catalog.chart.classification}</td>
                </tr>
              )}
              {catalog.chart.edition && (
                <tr>
                  <th>Edition</th>
                  <td>{catalog.chart.edition}</td>
                </tr>
              )}
              {catalog.chart.noticeToMariners && (
                <tr>
                  <th>Notice to Mariners</th>
                  <td>{catalog.chart.noticeToMariners}</td>
                </tr>
              )}
            </>
          )}
          <tr>
            <th>File</th>
            <td>{chart.fileName}</td>
          </tr>
          <tr>
            <th>Size</th>
            <td>{(chart.sizeBytes / 1024).toFixed(1)} KB</td>
          </tr>
          <tr>
            <th>Format</th>
            <td>
              {chart.format === "kap" ? "BSB/KAP raster chart" : "Unknown"}
            </td>
          </tr>
          {kap?.width && (
            <tr>
              <th>Raster</th>
              <td>
                {kap.width} × {kap.height} px, {kap.palette.size} colours
              </td>
            </tr>
          )}
          {kap?.scale && (
            <tr>
              <th>Scale</th>
              <td>1:{kap.scale.toLocaleString()}</td>
            </tr>
          )}
          {kap?.projection && (
            <tr>
              <th>Projection</th>
              <td>{kap.projection}</td>
            </tr>
          )}
          {kap?.datum && (
            <tr>
              <th>Datum</th>
              <td>{kap.datum}</td>
            </tr>
          )}
          {kap?.depthUnits && (
            <tr>
              <th>Depths</th>
              <td>{kap.depthUnits}</td>
            </tr>
          )}
          {kap && (
            <tr>
              <th>Reference points</th>
              <td>{kap.refs.length}</td>
            </tr>
          )}
          {kap && (
            <tr>
              <th>Border points</th>
              <td>{kap.border.length}</td>
            </tr>
          )}
          {decodeMs !== undefined && (
            <tr>
              <th>Decoded in</th>
              <td>{Math.round(decodeMs)} ms</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
