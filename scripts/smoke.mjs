// End-to-end smoke test: loads dist/ into a throwaway headless Chrome profile, opens every file
// type and runs a few tools, and fails on any page error. Usage:
//   node scripts/smoke.mjs <fixtures folder> <screenshot folder> [chrome.exe]
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const [fixtures = 'tests/fixtures', shots = 'smoke-shots', chromePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe'] = process.argv.slice(2);
mkdirSync(shots, { recursive: true });

const server = createServer((request, response) => {
  const name = decodeURIComponent(new URL(request.url, 'http://x').pathname.slice(1));
  const path = join(fixtures, name);
  if (!name || !existsSync(path)) {
    response.writeHead(404).end();
    return;
  }
  const type = name.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream';
  response.writeHead(200, { 'content-type': type, 'access-control-allow-origin': '*' }).end(readFileSync(path));
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await puppeteer.launch({
  executablePath: chromePath,
  headless: true,
  pipe: true,
  enableExtensions: true,
  userDataDir: mkdtempSync(join(tmpdir(), 'docsy-smoke-')),
  args: ['--no-first-run', '--no-default-browser-check', '--window-size=1280,900'],
  defaultViewport: { width: 1280, height: 900 },
});

const failures = [];
const id = await browser.installExtension(resolve('dist'));
const root = `chrome-extension://${id}`;
console.log('extension', id);

async function open(url, label) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    // A 404 message doesn't name its URL in the text, only in its location: the test server has no favicon.
    const where = `${message.text()} ${message.location()?.url ?? ''}`;
    if (message.type() === 'error' && !/Content Security Policy|favicon/.test(where)) errors.push(`console: ${message.text()}`);
  });
  await page.goto(url, { waitUntil: 'load' });
  return { page, errors, label };
}

async function finish({ page, errors, label }, settleMs = 1500) {
  await new Promise((done) => setTimeout(done, settleMs));
  await page.screenshot({ path: join(shots, `${label}.png`) });
  if (errors.length) failures.push(`${label}: ${errors.join(' | ')}`);
  console.log(errors.length ? 'FAIL' : 'ok  ', label, errors.slice(0, 3).join(' | '));
  await page.close();
}

async function viewer(file, check) {
  const run = await open(`${root}/viewer.html?url=${encodeURIComponent(`${base}/${file}`)}`, `view-${file}`);
  try {
    await run.page.waitForFunction(() => !document.querySelector('.viewer-body .spinner'), { timeout: 60_000 });
    if (check) await check(run.page);
  } catch (error) {
    run.errors.push(String(error.message ?? error));
  }
  await finish(run, 2500);
}

async function tool(toolId, file, after, openResult = false) {
  const run = await open(`${root}/tools.html?tool=${toolId}`, `tool-${toolId}`);
  try {
    const [chooser] = await Promise.all([run.page.waitForFileChooser({ timeout: 10_000 }), run.page.click('.tool-drop')]);
    await chooser.accept([resolve(fixtures, file)]);
    await run.page.waitForSelector('.tool-actions .btn', { timeout: 20_000 });
    if (after) await after(run.page);
    await run.page.waitForSelector('.tool-actions .btn:not([disabled])', { timeout: 20_000 });
    await run.page.click('.tool-actions .btn');
    await run.page.waitForFunction(() => [...document.querySelectorAll('.result, .note.error')].some((node) => node.checkVisibility()), { timeout: 120_000 });
    const error = await run.page.$eval('.note.error', (node) => (node.checkVisibility() ? node.textContent : null)).catch(() => null);
    if (error) run.errors.push(`tool error: ${error}`);
    if (openResult && !error) {
      const opened = new Promise((done) => browser.once('targetcreated', (target) => done(target.page())));
      await run.page.click('.result-file .btn-text');
      const resultPage = await opened;
      await resultPage.waitForFunction(() => !document.querySelector('.viewer-body .spinner'), { timeout: 60_000 });
      await new Promise((done) => setTimeout(done, 2500));
      await resultPage.screenshot({ path: join(shots, `result-${toolId}.png`) });
      await resultPage.close();
    }
  } catch (error) {
    run.errors.push(String(error.message ?? error));
  }
  await finish(run, 500);
}

await finish(await open(`${root}/home.html`, 'home'));
await finish(await open(`${root}/home.html?tab=tools`, 'home-tools'));
await finish(await open(`${root}/popup.html`, 'popup'));

await viewer('simple.pdf', (page) => page.waitForSelector('.pdfViewer .page canvas', { timeout: 20_000 }));
await viewer('mixed-sizes.pdf');
await viewer('long-500-pages.pdf', async (page) => {
  await page.keyboard.down('Control');
  await page.mouse.move(640, 450);
  await page.mouse.wheel({ deltaY: -300 });
  await page.keyboard.up('Control');
});
await viewer('rich.docx', (page) => page.waitForSelector('section.docx', { timeout: 20_000 }));
await viewer('word-3000.docx');
await viewer('rich.xlsx', (page) => page.waitForSelector('.grid-row', { timeout: 20_000 }));
await viewer('big-100k-rows.xlsx', (page) => page.waitForSelector('.grid-row', { timeout: 60_000 }));
await viewer('small.csv', (page) => page.waitForSelector('.cell', { timeout: 20_000 }));
await viewer('sample.pptx', (page) => page.waitForSelector('.slide', { timeout: 20_000 }));
await viewer('plain.txt', (page) => page.waitForSelector('.plain-text', { timeout: 20_000 }));
await viewer('Aadhaar_fake_ASHA1990.pdf', async (page) => {
  await page.waitForSelector('.unlock-card', { timeout: 20_000 });
  await page.screenshot({ path: join(shots, 'unlock-screen.png') });
  const inputs = await page.$$('.unlock-smart input');
  await inputs[0].type('Asha Devi');
  await inputs[1].type('1990');
  await page.click('.unlock-smart .btn-tonal');
  await page.waitForSelector('.pdfViewer .page', { timeout: 20_000 });
});

// Web PDF links open in Docvue.
{
  const run = await open('about:blank', 'intercept');
  await run.page.goto(`${base}/simple.pdf`).catch(() => undefined);
  await new Promise((done) => setTimeout(done, 2500));
  if (!run.page.url().startsWith(root)) run.errors.push(`not redirected: ${run.page.url()}`);
  await finish(run, 1500);
}

await tool('compress', 'scan-like.pdf', (page) => page.click('.options .chip'));
await tool('pdf-to-word', 'simple.pdf', undefined, true);
await tool('pdf-to-jpg', 'simple.pdf');
await tool('pdf-to-text', 'simple.pdf');
await tool('word-to-pdf', 'rich.docx', undefined, true);
await tool('text-to-pdf', 'plain.txt');
await tool('split', 'mixed-sizes.pdf');
await tool('organize', 'rotated-pages.pdf');
await tool('lock', 'simple.pdf', async (page) => {
  const fields = await page.$$('.options input[type=password]');
  await fields[0].type('abc123');
  await fields[1].type('abc123');
});

// Help us improve: every finished tool is counted under the app's ToolKind name, a developer (unpacked) copy never
// sends the count, and "Report a problem" sends straight to Docvue (no email app). Nothing is sent from here.
{
  const run = await open(`${root}/home.html?settings=1`, 'settings-feedback');
  try {
    await run.page.waitForFunction(() => document.body.innerText.includes('Share anonymous usage count'), { timeout: 10_000, polling: 200 });
    await new Promise((done) => setTimeout(done, 5500)); // past the count's start delay
    const state = await run.page.evaluate(async () => ({
      usage: (await chrome.storage.local.get('usage')).usage,
      install: (await chrome.management.getSelf()).installType,
    }));
    const ran = ['Compress', 'PdfToWord', 'PdfToImages', 'Text', 'WordToPdf', 'TextToPdf', 'Split', 'Organize', 'Lock'];
    const missing = ran.filter((kind) => !(state.usage?.tools?.[kind] >= 1));
    if (missing.length) run.errors.push(`not counted: ${missing.join(', ')}`);
    if (state.install !== 'development' || state.usage?.sentDay) run.errors.push(`developer copy sent a count (${state.install})`);
    await run.page.evaluate(() => [...document.querySelectorAll('.dialog .btn')].find((node) => node.textContent.includes('Report a problem'))?.click());
    await run.page.waitForFunction(() => [...document.querySelectorAll('.dialog h2')].some((node) => node.textContent === 'Help us improve'), { timeout: 10_000, polling: 200 });
    const labels = await run.page.evaluate(() => [...document.querySelectorAll('.dialog[open] .dialog-actions .btn')].map((node) => node.textContent.trim()));
    if (!labels.includes('Send') || labels.some((label) => /email/i.test(label))) run.errors.push(`report buttons: ${labels.join(', ')}`);
  } catch (error) {
    run.errors.push(String(error.message ?? error));
  }
  await finish(run, 500);
}

// Hindi and dark theme.
{
  const run = await open(`${root}/home.html`, 'home-hindi-dark');
  await run.page.evaluate(() => chrome.storage.local.set({ settings: { theme: 'dark', language: 'hi', openWebPdfs: true, openLocalPdfs: true, wordPageView: true, rememberPage: true, pdfNight: false } }));
  await run.page.reload({ waitUntil: 'load' });
  await finish(run, 1500);
  await finish(await open(`${root}/home.html?tab=tools`, 'tools-hindi-dark'));
  const unlock = await open(`${root}/viewer.html?url=${encodeURIComponent(`${base}/Aadhaar_fake_ASHA1990.pdf`)}`, 'unlock-hindi-dark');
  await unlock.page.waitForSelector('.unlock-card', { timeout: 20_000 }).catch(() => undefined);
  await finish(unlock, 800);
}

await browser.close();
server.close();
if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join('\n')}`);
  process.exit(1);
}
console.log('\nall smoke checks passed');
