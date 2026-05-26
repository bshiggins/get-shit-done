/**
 * Tests for UAT query handlers.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { uatRenderCheckpoint, auditUat } from './uat.js';

const SAMPLE_UAT = `---
status: draft
---
# UAT

## Current Test

number: 1
name: Login flow
expected: |
  User can sign in

## Other
`;

describe('uatRenderCheckpoint', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'gsd-uat-'));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('returns error when --file is missing', async () => {
    const r = await uatRenderCheckpoint([], tmpDir);
    const data = r.data as Record<string, unknown>;
    expect(data.error).toBeDefined();
  });

  it('renders checkpoint for valid UAT file', async () => {
    const f = join(tmpDir, '01-UAT.md');
    await writeFile(f, SAMPLE_UAT, 'utf-8');
    const r = await uatRenderCheckpoint(['--file', '01-UAT.md'], tmpDir);
    const data = r.data as Record<string, unknown>;
    expect(data.checkpoint).toBeDefined();
    expect(String(data.checkpoint)).toContain('CHECKPOINT');
    expect(data.test_number).toBe(1);
  });
});

describe('auditUat', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'gsd-uat-audit-'));
    await mkdir(join(tmpDir, '.planning', 'phases', '01-x'), { recursive: true });
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('returns empty results when no UAT files', async () => {
    const r = await auditUat([], tmpDir);
    const data = r.data as Record<string, unknown>;
    expect(Array.isArray(data.results)).toBe(true);
    const summary = data.summary as Record<string, unknown>;
    expect(summary.total_files).toBe(0);
    expect(summary.total_items).toBe(0);
    expect(summary.by_category).toEqual({});
    expect(summary.by_phase).toEqual({});
  });

  it('keys results by the bracket phase number, not the raw dir (GSD-02.02 read-path sweep)', async () => {
    // Bracket dir starts with a letter — the prior leading-digit regex fell back
    // to phaseNum=<full dir>, mis-keying by_phase on `GSD.02-03-bracket`.
    const bracketDir = join(tmpDir, '.planning', 'phases', 'GSD.02-03-bracket');
    await mkdir(bracketDir, { recursive: true });
    await writeFile(
      join(bracketDir, '03-HUMAN-UAT.md'),
      '### 1. Some check\nexpected: it works\nresult: pending\n',
      'utf-8',
    );

    const r = await auditUat([], tmpDir);
    const data = r.data as Record<string, unknown>;
    const results = data.results as Record<string, unknown>[];
    const summary = data.summary as Record<string, unknown>;

    expect(results.length).toBe(1);
    expect(results[0].phase).toBe('03');
    expect(results[0].phase_dir).toBe('GSD.02-03-bracket');
    expect((summary.by_phase as Record<string, number>)['03']).toBe(1);
  });
});
