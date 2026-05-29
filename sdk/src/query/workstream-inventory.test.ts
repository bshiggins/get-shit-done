import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { countRoadmapPhases } from './workstream-inventory.js';

describe('countRoadmapPhases — GSD.02-04 D-PORT bracket headings', () => {
  it('counts BRACKET phase headings instead of degrading to fallback', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gsd-wsi-'));
    const roadmapPath = join(dir, 'ROADMAP.md');
    await writeFile(
      roadmapPath,
      `## Milestone v1.0 — Test\n\n### [GSD.02] 03: Foo\n\n### [GSD.02] 04: Bar\n`,
      'utf-8',
    );

    // Fallback (99) is deliberately ≠ real count (2): before the bracket fix
    // the matcher finds nothing and returns the fallback.
    expect(countRoadmapPhases(roadmapPath, 99)).toBe(2);

    await rm(dir, { recursive: true, force: true });
  });

  it('still counts legacy `Phase N` headings', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gsd-wsi-'));
    const roadmapPath = join(dir, 'ROADMAP.md');
    await writeFile(
      roadmapPath,
      `## Milestone v1.0 — Test\n\n### Phase 3: Foo\n\n### Phase 4: Bar\n`,
      'utf-8',
    );

    expect(countRoadmapPhases(roadmapPath, 99)).toBe(2);

    await rm(dir, { recursive: true, force: true });
  });
});
