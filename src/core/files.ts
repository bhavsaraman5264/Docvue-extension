/** Saving and picking files from extension pages. */

import { desktop } from './platform';

export interface OutputFile {
  name: string;
  bytes: Uint8Array;
  mime: string;
}

export function toBlob(file: OutputFile): Blob {
  return new Blob([file.bytes as BlobPart], { type: file.mime });
}

/** Starts a normal browser download. Works for any size because the bytes go through a blob URL. */
export function downloadBlob(blob: Blob, name: string): void {
  // The desktop app has no download bar: it asks where to save, like any desktop program.
  const platform = desktop();
  if (platform) {
    void platform.saveFile(blob, name);
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Chrome copies the data when the download starts; a minute is plenty.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export interface PickedFile {
  file: File;
  handle: FileSystemFileHandle | null;
}

/**
 * Opens the system file picker. Uses the File System Access API when present, so the file can be
 * reopened from the recent list later without keeping a copy.
 */
export async function pickFiles(options: { accept: string; multiple?: boolean; useHandles?: boolean }): Promise<PickedFile[]> {
  // Desktop keeps a copy instead: its webview cannot ask again for a saved handle.
  if (options.useHandles && window.showOpenFilePicker && !desktop()) {
    try {
      const handles = await window.showOpenFilePicker({ multiple: options.multiple ?? false, id: 'docsy-open' });
      return Promise.all(handles.map(async (handle) => ({ file: await handle.getFile(), handle })));
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return [];
      // Some folders are blocked for the picker API. The classic input still works there.
    }
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = options.accept;
    input.multiple = options.multiple ?? false;
    input.addEventListener('change', () => resolve([...(input.files ?? [])].map((file) => ({ file, handle: null }))));
    input.addEventListener('cancel', () => resolve([]));
    input.click();
  });
}

/** Files from a drop, with handles when Chrome provides them. */
export async function droppedFiles(transfer: DataTransfer): Promise<PickedFile[]> {
  // Both calls must happen before the first await: Chrome empties the items after the drop event.
  const items = [...transfer.items].filter((item) => item.kind === 'file');
  const files = items.map((item) => item.getAsFile());
  const handles = await Promise.all(
    items.map(async (item) => {
      try {
        const handle = await item.getAsFileSystemHandle?.();
        return handle && handle.kind === 'file' ? (handle as FileSystemFileHandle) : null;
      } catch {
        return null;
      }
    }),
  );
  return files.flatMap((file, index) => (file ? [{ file, handle: handles[index] ?? null }] : []));
}

export async function readBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}
