const PATH_TYPE = 'text/wo-path';
const PATHS_TYPE = 'text/wo-paths';

export function writeVaultDragPaths(transfer: DataTransfer, path: string, paths = [path]): void {
  transfer.setData(PATHS_TYPE, JSON.stringify(paths));
  // Keep the single-path payload for existing Canvas and other drop handlers.
  transfer.setData(PATH_TYPE, path);
  transfer.effectAllowed = 'copyMove';
}

export function hasVaultDragPaths(transfer: DataTransfer): boolean {
  return transfer.types.includes(PATHS_TYPE) || transfer.types.includes(PATH_TYPE);
}

export function readVaultDragPaths(transfer: DataTransfer): string[] {
  const multi = transfer.getData(PATHS_TYPE);
  if (multi) {
    try {
      const paths = JSON.parse(multi);
      if (Array.isArray(paths)) return paths.filter((path): path is string => typeof path === 'string' && !!path);
    } catch { /* fall through to the single-path payload */ }
  }
  const single = transfer.getData(PATH_TYPE);
  return single ? [single] : [];
}
