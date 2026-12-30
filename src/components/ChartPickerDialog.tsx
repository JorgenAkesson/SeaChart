import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { ChartFolderNode } from '../chart/chartFolder';

interface ChartPickerDialogProps {
  root: ChartFolderNode;
  onCancel: () => void;
  onOpen: (indexes: number[]) => void;
}

function handleDialogKey(event: KeyboardEvent<HTMLElement>, dialog: HTMLElement | null, onCancel: () => void) {
  if (event.key === 'Escape') {
    event.preventDefault();
    onCancel();
  } else if (event.key === 'Tab') {
    const controls = [...(dialog?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)') ?? [])];
    if (event.shiftKey && event.target === controls[0]) {
      event.preventDefault();
      controls.at(-1)?.focus();
    } else if (!event.shiftKey && event.target === controls.at(-1)) {
      event.preventDefault();
      controls[0]?.focus();
    }
  }
}

function FolderRow({ folder, selected, onToggle, initialOpen = false }: {
  folder: ChartFolderNode;
  selected: Set<number>;
  onToggle: (indexes: number[], checked: boolean) => void;
  initialOpen?: boolean;
}) {
  const [open, setOpen] = useState(initialOpen);
  const [limit, setLimit] = useState(100);
  const checkedCount = folder.fileIndexes.reduce((count, index) => count + Number(selected.has(index)), 0);
  const checked = folder.fileIndexes.length > 0 && checkedCount === folder.fileIndexes.length;
  const children = [
    ...folder.folders.map((child) => ({ kind: 'folder' as const, child })),
    ...folder.files.map((file) => ({ kind: 'file' as const, file })),
  ];

  return (
    <li>
      <div className="chart-picker-row">
        <button type="button" className="chart-picker-expand" aria-expanded={open}
          aria-label={`${open ? 'Collapse' : 'Expand'} folder ${folder.path}`}
          onClick={() => setOpen(!open)}>{open ? '▾' : '▸'}</button>
        <label>
          <input type="checkbox" aria-label={`Select folder ${folder.path}`} checked={checked}
            disabled={!folder.fileIndexes.length}
            ref={(input) => { if (input) input.indeterminate = checkedCount > 0 && !checked; }}
            onChange={(event) => onToggle(folder.fileIndexes, event.target.checked)} />
          <span>{folder.name}{!folder.fileIndexes.length && ' (empty)'}</span>
        </label>
      </div>
      {open && children.length > 0 && (
        <ul>
          {children.slice(0, limit).map((entry) => entry.kind === 'folder'
            ? <FolderRow key={entry.child.path} folder={entry.child} selected={selected} onToggle={onToggle} />
            : <li key={entry.file.index} className="chart-picker-file">
              <label>
                <input type="checkbox" aria-label={`Select file ${folder.path}/${entry.file.name}`}
                  checked={selected.has(entry.file.index)}
                  onChange={(event) => onToggle([entry.file.index], event.target.checked)} />
                <span>{entry.file.name}</span>
              </label>
            </li>)}
          {children.length > limit && (
            <li><button type="button" onClick={() => setLimit((current) => current + 100)}>
              Show more ({limit} of {children.length} shown)
            </button></li>
          )}
        </ul>
      )}
    </li>
  );
}

export function ChartPickerDialog({ root, onCancel, onOpen }: ChartPickerDialogProps) {
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const dialogRef = useRef<HTMLElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => { cancelRef.current?.focus(); }, []);

  const toggle = (indexes: number[], checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      for (const index of indexes) {
        if (checked) next.add(index);
        else next.delete(index);
      }
      return next;
    });
  };

  return (
    <div className="dialog-backdrop">
      <section ref={dialogRef} className="dialog chart-picker-dialog" role="dialog" aria-modal="true"
        aria-labelledby="chart-picker-title" onKeyDown={(event) => handleDialogKey(event, dialogRef.current, onCancel)}>
        <h2 id="chart-picker-title">Open charts</h2>
        <p>Select files or folders. Selecting a folder includes all files in its subfolders.</p>
        <div className="chart-picker-tree">
          <ul><FolderRow folder={root} selected={selected} onToggle={toggle} initialOpen /></ul>
        </div>
        <p role="status">{selected.size} files selected</p>
        <div className="dialog-actions">
          <button type="button" ref={cancelRef} onClick={onCancel}>Cancel</button>
          <button type="button" className="primary" disabled={!selected.size}
            onClick={() => onOpen([...selected])}>Open selected</button>
        </div>
      </section>
    </div>
  );
}
