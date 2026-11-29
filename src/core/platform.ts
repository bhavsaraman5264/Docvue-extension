/**
 * Where these pages are running. The same pages ship as the Chrome extension and inside Docvue Desktop
 * (Tauri). The desktop app sets `window.docsyPlatform` before any page script runs; the extension never does.
 */
export interface DesktopPlatform {
  /** Shows the system Save dialog and writes the file. Resolves false if the user cancelled. */
  saveFile(blob: Blob, name: string): Promise<boolean>;
  /** Opens a Docvue page (home, viewer, tools) in a new window. */
  openWindow(url: string): Promise<void>;
  /** App version shown in Settings. */
  version: string;
}

declare global {
  interface Window {
    docsyPlatform?: DesktopPlatform;
  }
}

export function desktop(): DesktopPlatform | undefined {
  return typeof window === 'undefined' ? undefined : window.docsyPlatform;
}

/** True only inside the Chrome extension, where chrome.* APIs and extension settings exist. */
export function isExtension(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id);
}
