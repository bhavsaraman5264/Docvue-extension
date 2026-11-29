// Renders public/icons/logo.svg into the PNG sizes Chrome needs, using the installed Chrome.
//   node scripts/render-icons.mjs [chrome.exe]
import { readFileSync, writeFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const chromePath = process.argv[2] ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const svg = readFileSync('public/icons/logo.svg', 'utf8');
const browser = await puppeteer.launch({ executablePath: chromePath, headless: true });
const page = await browser.newPage();
for (const size of [16, 32, 48, 128, 512]) {
  await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  const png = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
  writeFileSync(`public/icons/icon${size}.png`, png);
}
await browser.close();
console.log('icons written');
