/**
 * SDK handler for `roadmap.upgrade` (`gsd-sdk query roadmap.upgrade ...`).
 *
 * The migration logic lives in `get-shit-done/bin/lib/roadmap-upgrade.cjs`
 * (a CJS-side tool that calls `git mv`, rewrites files, and gates on a
 * HEAD-sha sentinel for atomic rollback per GSD-02.01-06 D-13). The SDK
 * handler is a thin shell-out: it forks `node get-shit-done/bin/gsd-tools.cjs
 * roadmap upgrade ...` with the user-supplied args and returns the JSON
 * payload verbatim.
 *
 * Why register an SDK handler at all when the logic is CJS-only?
 * Registry-assembly invariant (commit 23b1fdc5): every canonical declared in
 * `command-manifest.*.ts` MUST have a corresponding entry in
 * `FAMILY_HANDLERS.<family>`, or the `registry-assembly` pipeline silently
 * skips dispatch from the SDK side. The thin shim satisfies the invariant
 * and lets callers reach the migration tool through both `gsd-tools` (CJS
 * CLI) and `gsd-sdk query` (SDK CLI) without duplicating the logic.
 *
 * Precedent: `from-gsd2` / `gsd2-import` is explicitly CLI-only AND NOT in
 * any manifest (QUERY-HANDLERS.md). The planner pick for GSD-02.01-06 was
 * the opposite — put `roadmap.upgrade` in the manifest. This shim is the
 * natural consequence of that pick.
 */

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import type { QueryHandler } from './utils.js';

function resolveGsdToolsPath(): string {
  // sdk/dist/query/roadmap-upgrade.js → repo root → get-shit-done/bin/gsd-tools.cjs
  const here = dirname(fileURLToPath(import.meta.url));
  // From `sdk/dist/query/` we need to climb three levels to reach the repo root.
  return resolve(here, '..', '..', '..', 'get-shit-done', 'bin', 'gsd-tools.cjs');
}

export const roadmapUpgrade: QueryHandler = async (args, projectDir) => {
  const toolPath = resolveGsdToolsPath();
  const result = spawnSync(
    process.execPath,
    [toolPath, 'roadmap', 'upgrade', ...args],
    { cwd: projectDir, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] },
  );

  // gsd-tools writes the JSON payload to stdout. The CJS `output()` helper
  // may emit `@file:/path` for payloads >50 KB; in practice this migration
  // tool's payload is far smaller. We still pass through the raw text so a
  // future large preview doesn't silently corrupt.
  const stdout = (result.stdout || '').trim();
  if (result.status !== 0 && !stdout) {
    return {
      data: {
        success: false,
        error: (result.stderr || '').trim() || 'roadmap-upgrade CLI exited non-zero with no output',
      },
    };
  }

  try {
    return { data: JSON.parse(stdout) };
  } catch {
    // Fall back to raw passthrough when the payload isn't JSON (e.g., @file:
    // marker). Callers can detect by `data.success === undefined`.
    return { data: { passthrough: stdout } };
  }
};
