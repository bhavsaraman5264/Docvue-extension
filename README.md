# Docvue for Chrome

The Docvue Android app, as a Chrome extension. Open PDF, Word, Excel, PowerPoint, CSV and text
files with clean zoom, and use the same 20 PDF and photo tools. Everything runs inside the
browser: files are never uploaded, and there is no account, ads or tracking. The only things that
leave the browser are a once-a-day anonymous usage count and reports the user
chooses to send; see [What is sent](#what-is-sent).

## Install (developer mode)

1. `npm install`
2. `npm run build` – type-checks and writes the extension to `dist/`.
3. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the
   `dist` folder.
4. Optional: on Docvue's card click **Details** and turn on **Allow access to file URLs**, so PDFs
   you open from your computer (`file://`) open in Docvue too.

`npm run dev` rebuilds on every change; click the reload icon on the extension card afterwards.
`npm test` runs the unit tests. `npm run zip` makes `release/docvue-chrome-<version>.zip` for the
Chrome Web Store.

## What it does

| Area | Features |
| --- | --- |
| PDF reader | Zoom that keeps the point under the cursor fixed (Ctrl + wheel, trackpad pinch, touch pinch, buttons), snaps to fit width when close, refits on window resize; thumbnails and table of contents; find with match count; go to page; rotate; night mode; one page / continuous / two-page views; form filling; print; remembers page and zoom per file |
| Password PDFs | Smart unlock for Aadhaar, ITR/AIS/e-PAN, Form 16, Form 26AS and bank statements from your own details (at most 8 guesses, nothing saved), or type the password |
| Word | DOCX as real pages or as flowing text; old DOC as text; password-protected DOCX |
| Excel | XLSX, XLS and CSV in a virtual grid (100,000+ rows stay smooth), sheet tabs, cell bar, find, copy |
| PowerPoint | PPTX slides with text and pictures in place; old PPT as text |
| Text | Big files load fast; wrap toggle; find |
| Tools | Compress, Merge, Split, Extract pages, Add password, Remove password, Organize pages, Watermark, Page numbers, PDF to Word, PDF to Excel, Word to PDF, Text to PDF, PDF to text, Scan to PDF (camera), Clean scan (with a page-by-page review), ID card copy, Photos to PDF, PDF to JPG, Exam photo and sign |
| Help us improve | Settings → "Help make Docvue better": Suggest a new tool, Share your opinion, Report a problem. One click on Send and the report goes straight to the Docvue team (no email app); offline, it is kept and sent by itself next time. |
| Chrome | Web PDFs open in Docvue (can be turned off), "Docvue ▸" in every right-click menu: on a link, open it or run that kind of file's tools in the side panel (PDF tools on PDF links, Word to PDF on Word links, Text to PDF on text and CSV links, photo tools on picture links), and on any other link (e.g. `download?id=45`) "Tools for this file…" downloads it, reads what it really is from its first bytes, and stops early for web pages and files Docvue can't use; on a photo, "Tools for this photo…"; anywhere else, "Open Docvue" (Settings → "Show Docvue in every right-click menu" limits it to document links), toolbar button opens a side panel that stays open while you work (pick a file, then view it in a new tab or convert, compress, merge and download or share right there), Alt+Shift+D opens the same panel, English and Hindi |

## Code layout

```
src/
  background/   service worker: web PDF redirect, context menus (menus.ts), shortcut
  core/         settings, i18n (en, hi), IndexedDB, recent files, file detection, errors,
                usage count and report sender (usage.ts, reportSender.ts; server address in net.ts)
  pdf/          pdf.js setup and the zoom rules (ported from ZoomRules.kt)
  viewers/      one view per format, all implementing DocumentView (types.ts)
  office/       DOC, PPT, PPTX parsers and Office decryption (ported from the app)
  unlock/       password rules (PasswordRules.kt) and the unlock screen
  tools/
    registry.ts the 20 tools (the 19 from ToolKind.kt plus PDF to Excel), and each one's ToolKind name
    engine/     pdf-lib work that runs in a Web Worker (merge, split, compress, ...)
    convert/    pdf.js and DOCX converters (PDF to Word/JPG/text, DOCX reader and writer)
    ui/         the tool screen pieces
  ui/           shared components, icons, dialogs, find bar
  pages/        entry points: home, viewer, tools, popup (the side panel)
tests/          Vitest unit tests, using fixtures from the Android app's tests
```

Design rules followed from the app: bytes decide the file type (not the name), the original file
is never changed (every tool writes a new file), errors are shown as plain messages from one
place (`core/errors.ts`), and passwords and file content never appear in logs or reports.

## Adding things

Each kind of thing is described once, as data, and every screen reads it from there:

| To add | Change | Picked up by itself |
| --- | --- | --- |
| A kind of file (e.g. `.odt`) | One line in `FILE_KINDS` (`core/detect.ts`); byte detection there and a view in `viewers/` if it is new | Labels, file pickers, the tools offered for it, the right-click menu, names of downloaded files |
| A tool | One entry in `TOOLS` (`tools/registry.ts`), its flow in `tools/ui/toolFlows.ts`, strings in `core/i18n/en.ts` and `hi.ts` | Tools tab, side panel, the viewer's menu, the right-click menu on matching links |
| A setting | `Settings` and its default (`core/settings.ts`), a switch in `ui/settingsDialog.ts`, strings | Saved and synced to every tab and the background worker |
| A right-click menu item | One entry in `menuEntries` (`background/menus.ts`): where it shows and what a click does; a case in `sw.ts` only for a new kind of action | Placed under the Docvue item, built in Docvue's language, its click routed by `menuAction` |

Menus, link checks and file kinds are pure functions with unit tests (`tests/menus.test.ts`,
`tests/fileKinds.test.ts`); the Chrome calls stay in `background/sw.ts` and the pages.

## Permissions

| Permission | Why |
| --- | --- |
| `<all_urls>` host access | Read the PDF you open from a website, so it can be shown in Docvue; also lets Docvue's pages reach Docvue's own server for reports and the usage count |
| `webRequest`, `webNavigation`, `tabs` | Notice that a tab is opening a PDF and show it in Docvue instead |
| `contextMenus` | The "Docvue ▸" right-click menu |
| `storage`, `unlimitedStorage` | Settings, the recent list, and copies of files you opened by drag and drop |

## What is sent

Docvue for Chrome uses the same server as the Android app (the `PDF-opener-usage-worker` folder next to this one, a Cloudflare
Worker at `https://docvue-usage.docvue.workers.dev`). Two things go there, and nothing else:

- **Usage count**, once a day, a few seconds after a Docvue page opens:
  `{"d":"2026-11-28","v":"1.0.0","l":"hi","m":true,"w":true,"t":{"Compress":3},"p":"chrome"}` – the day,
  Docvue's version, the language, whether this is the first count this month / week, how many times
  each tool finished (by the app's `ToolKind` name), and `p` = Chrome. No IDs, file names or anything
  about files. It is always on; there is no switch.
  A copy loaded unpacked (developer mode, `npm run dev`) never sends it, like the app's debug build.
- **Reports** from "Help us improve", only when the user presses Send. They see every word first:
  the kind, their note, Docvue's version, browser, language, and for a problem also screen size,
  memory and the recent event log (never file names, passwords or document text). The server
  mails it to support; the subject starts "Docvue for Chrome …", so it is easy to tell apart from
  Android's "Docvue …" reports.

Docvue Desktop shares these pages but can't reach the server, so it sends no count and keeps
email for reports. On the Chrome Web Store, declare the usage count in the privacy practices.

## Libraries

pdf.js (Apache-2.0), @cantoo/pdf-lib and @cantoo/fontkit (MIT), SheetJS Community Edition
(Apache-2.0), docx-preview (Apache-2.0), JSZip (MIT), @noble/hashes and @noble/ciphers (MIT),
Noto Sans and Noto Sans Devanagari fonts (SIL Open Font License, see `public/fonts/OFL.txt`).
