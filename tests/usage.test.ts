import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { memoryStore } from '../src/core/keyStore';
import { resultOf, type PostResult } from '../src/core/net';
import { FEEDBACK_CODE, MAX_PENDING, MAX_REPORT_CHARS, ReportSender, reportPayload } from '../src/core/reportSender';
import { MAX_TOOL_COUNT, UsageCounter, usageJson, UsagePing, weekOf, type UsageReport } from '../src/core/usage';
import { TOOL_KINDS, TOOLS } from '../src/tools/registry';

// Same cases as the app's UsageReportTest and ReportSenderTest.
const day = '2026-11-28'; // a Saturday

function report(overrides: Partial<UsageReport> = {}): UsageReport {
  return { day, version: '1.0.0', language: 'hi', firstThisMonth: true, firstThisWeek: false, tools: { Compress: 3, Merge: 1 }, ...overrides };
}

/** A fake server: answers in order, then keeps giving the last answer, and remembers what it got. */
function fakePost(...answers: PostResult[]) {
  const sent: Array<{ endpoint: string; json: string }> = [];
  const post = async (endpoint: string, json: string): Promise<PostResult> => {
    sent.push({ endpoint, json });
    return answers.length > 1 ? answers.shift()! : answers[0] ?? 'done';
  };
  return { post, sent };
}

describe('usage report (same as the app)', () => {
  it('sends only the fixed keys, plus where it came from', () => {
    const json = JSON.parse(usageJson(report()));
    expect(Object.keys(json)).toEqual(['d', 'v', 'l', 'm', 'w', 't', 'p']);
    expect(json).toEqual({ d: day, v: '1.0.0', l: 'hi', m: true, w: false, t: { Compress: 3, Merge: 1 }, p: 'chrome' });
  });

  it('cleans the version and language so the server never refuses them', () => {
    const json = JSON.parse(usageJson(report({ version: '1.0.0"<x>ü-beta.1234567890123', language: 'en' })));
    expect(json.v).toMatch(/^[0-9A-Za-z.-]{1,20}$/);
    expect(json.l).toBe('en');
  });

  it('stays small and caps counts, even with every tool used a lot', () => {
    const tools = Object.fromEntries(Object.values(TOOL_KINDS).map((kind) => [kind, 100_000]));
    const json = usageJson(report({ tools }));
    expect(new TextEncoder().encode(json).length).toBeLessThan(1024);
    expect(JSON.parse(json).t.Compress).toBe(MAX_TOOL_COUNT);
  });

  it('starts weeks on Monday like the server', () => {
    expect(weekOf('2026-11-28')).toBe('2026-11-23');
    expect(weekOf('2026-11-29')).toBe('2026-11-23');
    expect(weekOf('2026-11-30')).toBe('2026-11-30');
  });

  it('sends counts once a day and keeps what was used while sending', async () => {
    const counter = new UsageCounter(memoryStore());
    await counter.add('Compress');
    await counter.add('Compress');
    await counter.add('Scan');

    const first = (await counter.reportFor(day, '1.0.0', 'en'))!;
    expect(first.tools).toEqual({ Compress: 2, Scan: 1 });
    expect(first.firstThisMonth).toBe(true);
    expect(first.firstThisWeek).toBe(true);

    // A tool finished while the report was going: it goes next time.
    await counter.add('Compress');
    await counter.markSent(first);
    expect(await counter.reportFor(day, '1.0.0', 'en')).toBeNull();

    const next = (await counter.reportFor('2026-11-29', '1.0.0', 'en'))!;
    expect(next.tools).toEqual({ Compress: 1 });
    expect(next.firstThisMonth).toBe(false);
    expect(next.firstThisWeek).toBe(false); // Sunday is the same week

    await counter.markSent(next);
    const monday = (await counter.reportFor('2026-11-30', '1.0.0', 'en'))!;
    expect(monday.firstThisWeek).toBe(true);
    expect(monday.firstThisMonth).toBe(false);
    expect((await counter.reportFor('2026-12-01', '1.0.0', 'en'))!.firstThisMonth).toBe(true);
  });

  it('sends nothing when switched off, and forgets what was counted', async () => {
    const counter = new UsageCounter(memoryStore());
    expect(await counter.sharing()).toBe(true);
    await counter.add('Merge');
    await counter.setSharing(false);
    await counter.add('Merge');
    expect(await counter.sharing()).toBe(false);
    expect(await counter.reportFor(day, '1.0.0', 'en')).toBeNull();

    await counter.setSharing(true);
    expect((await counter.reportFor(day, '1.0.0', 'en'))!.tools).toEqual({});
  });

  it('never counts past the cap', async () => {
    const counter = new UsageCounter(memoryStore());
    for (let i = 0; i < MAX_TOOL_COUNT + 5; i++) counter.count('Split');
    await counter.add('Split');
    expect((await counter.reportFor(day, '1.0.0', 'en'))!.tools.Split).toBe(MAX_TOOL_COUNT);
  });

  it('pings once, keeps the counts when the server is away, and stays quiet for a developer copy', async () => {
    const counter = new UsageCounter(memoryStore());
    await counter.add('Compress');
    const options = { version: () => '1.0.0', language: () => 'en' as const, today: () => day };

    const away = fakePost('retry');
    expect(await new UsagePing(counter, 'https://server', { ...options, post: away.post }).ping()).toBe(false);
    expect((await counter.reportFor(day, '1.0.0', 'en'))!.tools).toEqual({ Compress: 1 });

    const server = fakePost('done');
    const ping = new UsagePing(counter, 'https://server', { ...options, post: server.post });
    expect(await ping.ping()).toBe(true);
    expect(server.sent).toEqual([{ endpoint: 'https://server', json: usageJson(report({ language: 'en', firstThisWeek: true, tools: { Compress: 1 } })) }]);
    expect(await ping.ping()).toBe(true);
    expect(server.sent).toHaveLength(1);

    const dev = fakePost('done');
    await counter.add('Merge');
    await new UsagePing(counter, 'https://server', { ...options, today: () => '2026-11-29', post: dev.post, canSend: async () => false }).ping();
    expect(dev.sent).toHaveLength(0);
  });

  it('gives every tool the app name the server counts', () => {
    expect(Object.keys(TOOL_KINDS).sort()).toEqual(TOOLS.map((tool) => tool.id).sort());
    expect(new Set(Object.values(TOOL_KINDS)).size).toBe(TOOLS.length);
    for (const kind of Object.values(TOOL_KINDS)) expect(kind).toMatch(/^[A-Za-z]{1,30}$/);
  });

  // The server lives in the PDF-opener-usage-worker folder next to this one. When it is there, its list must know every name.
  const server = resolve(__dirname, '../../PDF-opener-usage-worker/src/index.js');
  it.skipIf(!existsSync(server))('uses only names the server knows, and a platform it knows', () => {
    const source = readFileSync(server, 'utf8');
    const tools = source.match(/const TOOLS = new Set\(\[([\s\S]*?)\]\)/)?.[1] ?? '';
    const known = new Set([...tools.matchAll(/"([A-Za-z]+)"/g)].map((match) => match[1]));
    for (const kind of Object.values(TOOL_KINDS)) expect(known.has(kind), kind).toBe(true);
    expect(source).toMatch(/PLATFORMS = new Set\(\[[^\]]*"chrome"/);
  });
});

describe('report sender (same as the app)', () => {
  it('sends only kind, version and the report', () => {
    const json = JSON.parse(reportPayload('bug', '1.0.0', 'Docvue for Chrome problem: zoom\n"quote"'));
    expect(Object.keys(json)).toEqual(['k', 'v', 'b']);
    expect(json).toEqual({ k: 'bug', v: '1.0.0', b: 'Docvue for Chrome problem: zoom\n"quote"' });
  });

  it('cuts a very long report to what the server takes', () => {
    expect(JSON.parse(reportPayload('bug', '1.0.0', 'x'.repeat(MAX_REPORT_CHARS + 500))).b).toHaveLength(MAX_REPORT_CHARS);
  });

  it('uses the server kind names', () => {
    expect([FEEDBACK_CODE.suggest, FEEDBACK_CODE.feedback, FEEDBACK_CODE.bug]).toEqual(['idea', 'feedback', 'bug']);
  });

  const sender = (...answers: PostResult[]) => {
    const server = fakePost(...answers);
    return { server, sender: new ReportSender(memoryStore(), 'https://server/report', () => '1.0.0', server.post, 0) };
  };

  it('says sent when the server took it, and keeps nothing', async () => {
    const { sender: it1 } = sender('done');
    expect(await it1.send('bug', 'report')).toBe('sent');
    expect(await it1.pending()).toEqual([]);
  });

  it('keeps a report offline and sends the very same one later', async () => {
    const { sender: it1, server } = sender('retry', 'retry', 'done');
    expect(await it1.send('bug', 'report')).toBe('saved');
    expect(await it1.pending()).toHaveLength(1);
    expect(await it1.flush()).toBe(false);
    expect(await it1.pending()).toHaveLength(1);
    expect(await it1.flush()).toBe(true);
    expect(await it1.pending()).toEqual([]);
    expect(server.sent[0]!.json).toBe(server.sent.at(-1)!.json);
  });

  it('says failed when the server refuses, and keeps nothing', async () => {
    const { sender: it1 } = sender('rejected');
    expect(await it1.send('bug', 'report')).toBe('failed');
    expect(await it1.pending()).toEqual([]);
  });

  it('keeps only the newest five', async () => {
    const { sender: it1 } = sender('retry');
    for (let i = 0; i < 7; i++) await it1.send('bug', `report ${i}`);
    const left = (await it1.pending()).map((json) => JSON.parse(json).b);
    expect(left).toEqual([2, 3, 4, 5, 6].map((i) => `report ${i}`));
    expect(left).toHaveLength(MAX_PENDING);
  });

  it('is off without a server address', () => {
    expect(new ReportSender(memoryStore(), '').enabled).toBe(false);
  });

  it('reads server answers like the app', () => {
    expect(resultOf(204)).toBe('done');
    expect(resultOf(400)).toBe('rejected');
    expect(resultOf(413)).toBe('rejected');
    expect(resultOf(408)).toBe('retry');
    expect(resultOf(429)).toBe('retry');
    expect(resultOf(502)).toBe('retry');
    expect(resultOf(503)).toBe('retry');
    expect(resultOf(0)).toBe('retry');
  });
});
