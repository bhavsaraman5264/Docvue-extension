import { findTool, type ToolId } from '../tools/registry';

/**
 * A link picked from the right-click menu, handed from the background worker to the side panel.
 * It goes through session storage, not a message, so the panel gets it both when it was already
 * open (storage change) and when the click is what opened it (read on start).
 */
export interface PanelRequest {
  id: string;
  /** The tool to run on the link's file, or null to show the file with every tool that takes it. */
  tool: ToolId | null;
  url: string;
  /** Only the panel in the window the click came from takes it. */
  windowId: number;
  at: number;
}

const KEY = 'panelRequest';
/** The panel opens within a second or two. A request nobody took by then is stale. */
export const PANEL_REQUEST_LIFETIME_MS = 30_000;

/** True for a fresh, well-formed request meant for this window. */
export function isRequestFor(value: unknown, windowId: number, now: number): value is PanelRequest {
  if (!value || typeof value !== 'object') return false;
  const request = value as Partial<PanelRequest>;
  return (
    typeof request.id === 'string' &&
    typeof request.url === 'string' &&
    typeof request.at === 'number' &&
    request.windowId === windowId &&
    (request.tool === null || (typeof request.tool === 'string' && findTool(request.tool) !== undefined)) &&
    now - request.at >= 0 &&
    now - request.at < PANEL_REQUEST_LIFETIME_MS
  );
}

export async function sendPanelRequest(request: PanelRequest): Promise<void> {
  await chrome.storage.session.set({ [KEY]: request });
}

/** Forgets a request the panel will never take, e.g. because it could not open. */
export async function dropPanelRequest(id: string): Promise<void> {
  const stored = (await chrome.storage.session.get(KEY))[KEY] as Partial<PanelRequest> | undefined;
  if (stored?.id === id) await chrome.storage.session.remove(KEY);
}

/** The request for this window, removed so it runs once. Null when there is none. */
export async function takePanelRequest(windowId: number): Promise<PanelRequest | null> {
  const stored: unknown = (await chrome.storage.session.get(KEY))[KEY];
  if (!isRequestFor(stored, windowId, Date.now())) return null;
  await chrome.storage.session.remove(KEY);
  return stored;
}

/** Calls back whenever a new request is sent. */
export function onPanelRequest(listener: () => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes[KEY]?.newValue) listener();
  });
}
