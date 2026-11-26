import { useState } from 'react';

interface SideMenuProps {
  open: boolean;
  onClose: () => void;
  onDownload: () => void;
  onOpenLocal: () => void;
  onClear: () => void;
  hasChart: boolean;
  demoActive: boolean;
  onToggleDemo: () => void;
  charts: { id: string; title: string; visible: boolean; filterCode?: string }[];
  onRemoveCharts: (ids: string[]) => void;
  onSetChartEnabled: (id: string, enabled: boolean) => void;
  onZoomSettings: () => void;
}

export function SideMenu({ open, onClose, onDownload, onOpenLocal, onClear, hasChart, demoActive, onToggleDemo, charts, onRemoveCharts, onSetChartEnabled, onZoomSettings }: SideMenuProps) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const query = search.trim().toLocaleLowerCase();
  const filteredCharts = charts.filter((chart) =>
    chart.title.toLocaleLowerCase().includes(query),
  );
  const selectedIds = filteredCharts.filter((chart) => selected.has(chart.id)).map((chart) => chart.id);
  const allSelected = filteredCharts.length > 0 && selectedIds.length === filteredCharts.length;

  return (
    <>
      <div className={`scrim ${open ? 'visible' : ''}`} onClick={onClose} />
      <nav className={`side-menu ${open ? 'open' : ''}`} aria-hidden={!open}>
        <div className="side-menu-header">SeaChart</div>
        <button className="menu-item" onClick={onDownload}>
          <span className="menu-icon">⬇</span> Download sea chart…
        </button>
        <button className="menu-item" onClick={onOpenLocal}>
          <span className="menu-icon">📂</span> Open chart files…
        </button>
        <button className="menu-item" onClick={onToggleDemo}>
          <span className="menu-icon">⌖</span> {demoActive ? 'Stop demo GPS' : 'Start demo GPS (Varberg)'}
        </button>
        <button className="menu-item" onClick={onZoomSettings}>
          <span className="menu-icon" aria-hidden="true">≣</span> Chart visibility by zoom…
        </button>
        <button className="menu-item" onClick={onClear} disabled={!hasChart}>
          <span className="menu-icon">✕</span> Close all charts
        </button>
        {charts.length > 0 && (
          <details className="menu-chart-list">
            <summary>Remove opened charts ({charts.length})</summary>
            <div className="menu-chart-filters">
              <p>Disabled charts stay hidden at every zoom. Selection checkboxes are for removal.</p>
              <p>Filter shows the CHT/NA prefix used for zoom visibility. "-" means no prefix.</p>
              <label>
                Search charts
                <input
                  type="search"
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setSelected(new Set());
                  }}
                  placeholder="Chart name"
                />
              </label>
              <p role="status">{filteredCharts.length} of {charts.length} charts</p>
              <label className="menu-chart-select">
                <input
                  type="checkbox"
                  checked={allSelected}
                  ref={(input) => { if (input) input.indeterminate = selectedIds.length > 0 && !allSelected; }}
                  disabled={filteredCharts.length === 0}
                  onChange={(event) => setSelected(new Set(event.target.checked ? filteredCharts.map((chart) => chart.id) : []))}
                />
                Select all filtered charts
              </label>
              <button
                className="menu-item"
                disabled={selectedIds.length === 0}
                onClick={() => {
                  onRemoveCharts(selectedIds);
                  setSelected(new Set());
                }}
              >Remove selected ({selectedIds.length})</button>
            </div>
            {filteredCharts.length === 0 && <p className="menu-chart-empty">No charts match your search.</p>}
            {filteredCharts.length > 0 && (
              <div className="menu-chart-header" aria-hidden="true">
                <span>Chart</span>
                <span title="Filtering characters">Filter</span>
                <span>State</span>
                <span />
              </div>
            )}
            {filteredCharts.map((chart) => (
              <div className="menu-chart-row" key={chart.id}>
                <label className="menu-chart-select">
                  <input
                    type="checkbox"
                    aria-label={`Select chart ${chart.title}`}
                    checked={selected.has(chart.id)}
                    onChange={(event) => {
                      const next = new Set(selected);
                      if (event.target.checked) next.add(chart.id);
                      else next.delete(chart.id);
                      setSelected(next);
                    }}
                  />
                  <span className="menu-chart-title">{chart.title}</span>
                </label>
                <span
                  className="menu-chart-code"
                  title={chart.filterCode ? `CHT/NA filtering prefix: ${chart.filterCode}` : 'No CHT/NA filtering prefix'}
                  aria-label={`Filtering characters: ${chart.filterCode ?? 'none'}`}
                >{chart.filterCode ?? '-'}</span>
              <button
                className="menu-item menu-chart-visibility"
                aria-label={`Chart ${chart.title} enabled`}
                aria-pressed={chart.visible}
                onClick={() => onSetChartEnabled(chart.id, !chart.visible)}
              >
                {chart.visible ? 'Enabled' : 'Disabled'}
              </button>
              <button
                className="menu-item"
                aria-label={`Remove chart ${chart.title}`}
                onClick={() => onRemoveCharts([chart.id])}
              >
                <span className="menu-icon" aria-hidden="true">✕</span>
              </button>
              </div>
            ))}
          </details>
        )}
      </nav>
    </>
  );
}
