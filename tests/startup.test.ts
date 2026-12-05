import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Keeps Docvue fast to open: no page and not the background worker may load a big library at
 * start. They load when first needed, through `src/core/libraries.ts` or an `import()`.
 */
const HEAVY = ['pdfjs-dist', 'jszip', 'xlsx', 'docx-preview', '@cantoo/pdf-lib', '@cantoo/fontkit'];
const ENTRIES = ['src/pages/home.ts', 'src/pages/popup.ts', 'src/pages/tools.ts', 'src/pages/viewer.ts', 'src/background/sw.ts'];
const ROOT = join(__dirname, '..');

/** What a file imports at start: `import … from`, bare `import '…'` and `export … from`, but not `import type` or `import()`. */
function startImports(source: string): string[] {
  const found: string[] = [];
  const statement = /^\s*(import|export)\s+(?!type\b)(?:([^'";]*?)\s+from\s+)?['"]([^'"]+)['"]/gm;
  for (const [, , clause, specifier] of source.matchAll(statement)) {
    // `import { type A, type B } from` brings no code.
    const names = clause?.trim().match(/^\{([^}]*)\}$/)?.[1].split(',').map((name) => name.trim()).filter(Boolean);
    if (names?.length && names.every((name) => name.startsWith('type '))) continue;
    found.push(specifier);
  }
  return found;
}

function resolveLocal(from: string, specifier: string): string | null {
  const base = join(dirname(from), specifier);
  for (const path of [`${base}.ts`, join(base, 'index.ts'), base]) if (path.endsWith('.ts') && existsSync(path)) return path;
  return null;
}

/** Every big library a file reaches at start, each with the chain of files that brings it in. */
function heavyAtStart(entry: string): string[] {
  const seen = new Set<string>();
  const found: string[] = [];
  const visit = (file: string, chain: string[]) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const specifier of startImports(readFileSync(file, 'utf8'))) {
      if (specifier.startsWith('.')) {
        const next = resolveLocal(file, specifier);
        if (next) visit(next, [...chain, relative(ROOT, next).split(sep).join('/')]);
      } else if (HEAVY.some((library) => specifier === library || specifier.startsWith(`${library}/`))) {
        found.push([...chain, specifier].join(' → '));
      }
    }
  };
  visit(join(ROOT, entry), [entry]);
  return found;
}

describe('opening Docvue stays fast', () => {
  for (const entry of ENTRIES) {
    it(`${entry} loads no big library at start`, () => {
      expect(heavyAtStart(entry)).toEqual([]);
    });
  }

  it('would notice a big library imported at start', () => {
    expect(startImports("import JSZip from 'jszip';\nimport type { A } from 'pdfjs-dist';\nimport { type B } from 'xlsx';\nconst x = await import('docx-preview');")).toEqual(['jszip']);
    expect(heavyAtStart('src/pdf/pdfjs.ts')).toContain('src/pdf/pdfjs.ts → pdfjs-dist');
    // Through other files too: the PDF converters reach pdf.js by way of pdfjs.ts.
    expect(heavyAtStart('src/tools/convert/fromPdf.ts')).toContain('src/tools/convert/fromPdf.ts → src/pdf/pdfjs.ts → pdfjs-dist');
  });
});
