import { Capacitor, registerPlugin } from '@capacitor/core';

export interface FolderEntry {
  name: string;
  uri: string;
  relativePath: string;
  size?: number;
}

interface ChartFolderPlugin {
  select(): Promise<{ cancelled: boolean; rootName: string; folders: string[]; files: FolderEntry[] }>;
}

const chartFolder = registerPlugin<ChartFolderPlugin>('ChartFolder');

export interface ChartFolderNode {
  name: string;
  path: string;
  folders: ChartFolderNode[];
  files: { name: string; index: number }[];
  fileIndexes: number[];
}

export function buildChartFolderTree(rootName: string, folders: string[], files: { name: string; relativePath: string }[]): ChartFolderNode {
  const root: ChartFolderNode = { name: rootName, path: rootName, folders: [], files: [], fileIndexes: [] };
  const nodes = new Map([[rootName, root]]);
  const getFolder = (path: string): ChartFolderNode => {
    const parts = path.split('/');
    if (parts[0] !== rootName || parts.some((part) => !part)) throw new Error(`Invalid folder path: ${path}`);
    let node = root;
    for (const part of parts.slice(1)) {
      const currentPath = `${node.path}/${part}`;
      let child = nodes.get(currentPath);
      if (!child) {
        child = { name: part, path: currentPath, folders: [], files: [], fileIndexes: [] };
        nodes.set(currentPath, child);
        node.folders.push(child);
      }
      node = child;
    }
    return node;
  };
  for (const path of folders) getFolder(path);
  files.forEach((file, index) => {
    const separator = file.relativePath.lastIndexOf('/');
    if (separator < 0 || file.relativePath.slice(separator + 1) !== file.name) {
      throw new Error(`Invalid file path: ${file.relativePath}`);
    }
    const folder = getFolder(file.relativePath.slice(0, separator));
    folder.files.push({ name: file.name, index });
    let current: ChartFolderNode | undefined = folder;
    while (current) {
      current.fileIndexes.push(index);
      const parent = current.path.lastIndexOf('/');
      current = parent < 0 ? undefined : nodes.get(current.path.slice(0, parent));
    }
  });
  for (const node of nodes.values()) {
    node.folders.sort((a, b) => a.name.localeCompare(b.name));
    node.files.sort((a, b) => a.name.localeCompare(b.name));
  }
  return root;
}

export async function folderEntriesToFiles(entries: FolderEntry[], signal?: AbortSignal): Promise<{ file: File; relativePath: string }[]> {
  const files: { file: File; relativePath: string }[] = [];
  for (const entry of entries) {
    signal?.throwIfAborted();
    const response = await fetch(Capacitor.convertFileSrc(entry.uri), { signal });
    if (!response.ok) throw new Error(`Cannot read ${entry.name} (HTTP ${response.status}).`);
    const blob = await response.blob();
    signal?.throwIfAborted();
    if (entry.size !== undefined && blob.size !== entry.size) throw new Error(`Cannot read all of ${entry.name}.`);
    files.push({ file: new File([blob], entry.name), relativePath: entry.relativePath });
  }
  return files;
}

export async function selectAndroidChartFolder(signal?: AbortSignal): Promise<{ rootName: string; folders: string[]; files: FolderEntry[] } | null> {
  const result = await chartFolder.select();
  signal?.throwIfAborted();
  return result.cancelled ? null : result;
}
