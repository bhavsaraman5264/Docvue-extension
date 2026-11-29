/**
 * Docvue's server (the same Cloudflare Worker as the Android app's `BuildConfig.SERVER_URL`), with no `/` at the end.
 * Usage counts go to `SERVER_URL`, reports to `SERVER_URL/report`. The extension's `<all_urls>` host access lets its
 * pages post here without CORS.
 */
export const SERVER_URL = 'https://docvue-usage.docvue.workers.dev';

const TIMEOUT_MS = 10_000;

/** Like the app's PostResult: it arrived, the server said no (don't send again), or try again later. */
export type PostResult = 'done' | 'rejected' | 'retry';

export type Post = (endpoint: string, json: string) => Promise<PostResult>;

/** Like the app's JsonPost.kt: a small JSON body, no cookies, no redirects, no referrer. */
export const postJson: Post = async (endpoint, json) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: json,
      signal: controller.signal,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'manual',
      referrerPolicy: 'no-referrer',
    });
    return resultOf(response.status);
  } catch {
    return 'retry';
  } finally {
    clearTimeout(timer);
  }
};

/** Same rules as the app: 2xx done; 408 and 429 later; other 4xx never; anything else (5xx, redirect) later. */
export function resultOf(code: number): PostResult {
  if (code >= 200 && code <= 299) return 'done';
  if (code === 408 || code === 429) return 'retry';
  if (code >= 400 && code <= 499) return 'rejected';
  return 'retry';
}
