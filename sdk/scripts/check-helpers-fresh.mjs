#!/usr/bin/env node
/**
 * Freshness check for helpers.generated.cjs.
 *
 * Regenerates the expected CJS content in-memory (without writing to disk)
 * and compares it to the committed file. Exits 0 if they match, 1 if stale.
 *
 * Uses the cleaner pattern: imports buildHelpersCjs() from the generator
 * directly rather than duplicating the build logic.
 *
 * Run: node sdk/scripts/check-helpers-fresh.mjs
 * (Requires sdk/dist to be built first — `npm run build` in sdk/.)
 */

import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

// Import the generator function directly (avoids duplicating logic).
const { buildHelpersCjs } = await import('./gen-helpers.mjs');

const expected = await buildHelpersCjs();

const committedPath = resolve(here, '..', '..', 'get-shit-done', 'bin', 'lib', 'helpers.generated.cjs');
const committed = await readFile(committedPath, 'utf-8');

if (expected === committed) {
  console.log('helpers.generated.cjs is fresh');
  process.exit(0);
} else {
  console.error('helpers.generated.cjs is STALE.');
  console.error('Regenerate: cd sdk && npm run gen:helpers');
  process.exit(1);
}
