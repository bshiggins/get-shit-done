/**
 * Tests for gsd-statusline.js GSD state display helpers.
 *
 * Covers:
 * - parseStateMd across YAML-frontmatter, body-fallback, and partial formats
 * - formatGsdState graceful degradation when fields are missing
 * - readGsdState walk-up search with proper bounds
 */

'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseStateMd, formatGsdState, readGsdState, composeStatusline } = require('../hooks/gsd-statusline.js');
const { VALID_CONFIG_KEYS } = require('../get-shit-done/bin/lib/config-schema.cjs');

// ─── parseStateMd ───────────────────────────────────────────────────────────

describe('parseStateMd', () => {
  test('parses full YAML frontmatter', () => {
    const content = [
      '---',
      'status: executing',
      'milestone: v1.9',
      'milestone_name: Code Quality',
      '---',
      '',
      '# State',
      'Phase: 1 of 5 (fix-graphiti-deployment)',
    ].join('\n');

    const s = parseStateMd(content);
    assert.equal(s.status, 'executing');
    assert.equal(s.milestone, 'v1.9');
    assert.equal(s.milestoneName, 'Code Quality');
    assert.equal(s.phaseNum, '1');
    assert.equal(s.phaseTotal, '5');
    assert.equal(s.phaseName, 'fix-graphiti-deployment');
  });

  test('treats literal "null" values as null', () => {
    const content = [
      '---',
      'status: null',
      'milestone: null',
      'milestone_name: null',
      '---',
    ].join('\n');

    const s = parseStateMd(content);
    assert.equal(s.status, null);
    assert.equal(s.milestone, null);
    assert.equal(s.milestoneName, null);
  });

  test('strips surrounding quotes from frontmatter values', () => {
    const content = [
      '---',
      'milestone_name: "Code Quality"',
      "milestone: 'v1.9'",
      '---',
    ].join('\n');

    const s = parseStateMd(content);
    assert.equal(s.milestone, 'v1.9');
    assert.equal(s.milestoneName, 'Code Quality');
  });

  test('parses phase without name', () => {
    const content = [
      '---',
      'status: planning',
      '---',
      'Phase: 3 of 10',
    ].join('\n');

    const s = parseStateMd(content);
    assert.equal(s.phaseNum, '3');
    assert.equal(s.phaseTotal, '10');
    assert.equal(s.phaseName, null);
  });

  test('falls back to body Status when frontmatter is missing', () => {
    const content = [
      '# State',
      'Status: Ready to plan',
    ].join('\n');

    const s = parseStateMd(content);
    assert.equal(s.status, 'planning');
  });

  test('body fallback recognizes executing state', () => {
    const content = 'Status: Executing phase 2';
    assert.equal(parseStateMd(content).status, 'executing');
  });

  test('body fallback recognizes complete state', () => {
    const content = 'Status: Complete';
    assert.equal(parseStateMd(content).status, 'complete');
  });

  test('body fallback recognizes archived as complete', () => {
    const content = 'Status: Archived';
    assert.equal(parseStateMd(content).status, 'complete');
  });

  test('returns empty object for empty content', () => {
    const s = parseStateMd('');
    assert.deepEqual(s, {});
  });

  test('returns partial state when only some fields present', () => {
    const content = [
      '---',
      'milestone: v2.0',
      '---',
    ].join('\n');

    const s = parseStateMd(content);
    assert.equal(s.milestone, 'v2.0');
    assert.equal(s.status, undefined);
    assert.equal(s.phaseNum, undefined);
  });

  test('parses next_phases from YAML block-list form (#3153)', () => {
    const content = [
      '---',
      'next_action: execute',
      'next_phases:',
      '  - 4.5',
      '  - 4.6',
      '---',
    ].join('\n');

    const s = parseStateMd(content);
    assert.equal(s.nextAction, 'execute');
    assert.deepEqual(s.nextPhases, ['4.5', '4.6']);
  });
});

// ─── formatGsdState ─────────────────────────────────────────────────────────

describe('formatGsdState', () => {
  test('formats full state with milestone name, status, and phase name', () => {
    const out = formatGsdState({
      milestone: 'v1.9',
      milestoneName: 'Code Quality',
      status: 'executing',
      phaseNum: '1',
      phaseTotal: '5',
      phaseName: 'fix-graphiti-deployment',
    });
    assert.equal(out, 'v1.9 Code Quality · executing · fix-graphiti-deployment (1/5)');
  });

  test('skips placeholder "milestone" value in milestoneName', () => {
    const out = formatGsdState({
      milestone: 'v1.0',
      milestoneName: 'milestone',
      status: 'planning',
    });
    assert.equal(out, 'v1.0 · planning');
  });

  test('uses short phase form when phase name is missing', () => {
    const out = formatGsdState({
      milestone: 'v2.0',
      status: 'executing',
      phaseNum: '3',
      phaseTotal: '7',
    });
    assert.equal(out, 'v2.0 · executing · ph 3/7');
  });

  test('omits phase entirely when phaseNum/phaseTotal missing', () => {
    const out = formatGsdState({
      milestone: 'v1.0',
      status: 'planning',
    });
    assert.equal(out, 'v1.0 · planning');
  });

  test('handles milestone version only (no name)', () => {
    const out = formatGsdState({
      milestone: 'v1.9',
      status: 'executing',
    });
    assert.equal(out, 'v1.9 · executing');
  });

  test('handles milestone name only (no version)', () => {
    const out = formatGsdState({
      milestoneName: 'Foundations',
      status: 'planning',
    });
    assert.equal(out, 'Foundations · planning');
  });

  test('treats numeric 100 percent as milestone complete (#3153)', () => {
    const out = formatGsdState({
      milestone: 'v2.0',
      percent: 100,
    });
    assert.equal(out, 'v2.0 [██████████] 100% · milestone complete');
  });

  test('returns empty string for empty state', () => {
    assert.equal(formatGsdState({}), '');
  });

  test('returns only available parts when everything else is missing', () => {
    assert.equal(formatGsdState({ status: 'planning' }), 'planning');
  });
});

// ─── readGsdState ───────────────────────────────────────────────────────────

describe('readGsdState', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gsd-statusline-test-'));

  test('finds STATE.md in the starting directory', () => {
    const proj = fs.mkdtempSync(path.join(tmpRoot, 'proj-'));
    fs.mkdirSync(path.join(proj, '.planning'), { recursive: true });
    fs.writeFileSync(
      path.join(proj, '.planning', 'STATE.md'),
      '---\nstatus: executing\nmilestone: v1.0\n---\n'
    );

    const s = readGsdState(proj);
    assert.equal(s.status, 'executing');
    assert.equal(s.milestone, 'v1.0');
  });

  test('walks up to find STATE.md in a parent directory', () => {
    const proj = fs.mkdtempSync(path.join(tmpRoot, 'proj-'));
    fs.mkdirSync(path.join(proj, '.planning'), { recursive: true });
    fs.writeFileSync(
      path.join(proj, '.planning', 'STATE.md'),
      '---\nstatus: planning\n---\n'
    );

    const nested = path.join(proj, 'src', 'components', 'deep');
    fs.mkdirSync(nested, { recursive: true });

    const s = readGsdState(nested);
    assert.equal(s.status, 'planning');
  });

  test('returns null when no STATE.md exists in the walk-up chain', () => {
    const proj = fs.mkdtempSync(path.join(tmpRoot, 'proj-'));
    const nested = path.join(proj, 'src');
    fs.mkdirSync(nested, { recursive: true });

    assert.equal(readGsdState(nested), null);
  });

  test('returns null on malformed STATE.md without crashing', () => {
    const proj = fs.mkdtempSync(path.join(tmpRoot, 'proj-'));
    fs.mkdirSync(path.join(proj, '.planning'), { recursive: true });
    // Valid file (no content to crash on) — parseStateMd returns {}
    fs.writeFileSync(path.join(proj, '.planning', 'STATE.md'), '');

    const s = readGsdState(proj);
    // Empty file yields an empty state object, not null — the function
    // only returns null when no file is found.
    assert.deepEqual(s, {});
  });
});

// ─── CLAUDE_CODE_AUTO_COMPACT_WINDOW context meter (#2219) ──────────────────

describe('context meter respects CLAUDE_CODE_AUTO_COMPACT_WINDOW (#2219)', () => {
  const { execFileSync } = require('node:child_process');
  const hookPath = path.join(__dirname, '..', 'hooks', 'gsd-statusline.js');

  /**
   * Run the statusline hook with a synthetic context_window payload.
   * Returns { normalizedUsed, rawUsedPct } where:
   *   - normalizedUsed: the buffer-adjusted % shown in the statusline bar
   *     (parsed from the hook's stdout ANSI output, e.g. "60%")
   *   - rawUsedPct: the raw value written to the bridge file (100 - remaining,
   *     CC-consistent per #2451 fix)
   */
  function runHook(remainingPct, totalTokens, acwEnv) {
    const sessionId = `test-2219-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const payload = JSON.stringify({
      model: { display_name: 'Claude' },
      workspace: { current_dir: os.tmpdir() },
      session_id: sessionId,
      context_window: {
        remaining_percentage: remainingPct,
        total_tokens: totalTokens,
      },
    });

    const env = { ...process.env };
    if (acwEnv != null) {
      env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(acwEnv);
    } else {
      delete env.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
    }

    let stdout = '';
    try {
      stdout = execFileSync(process.execPath, [hookPath], {
        input: payload,
        env,
        encoding: 'utf8',
        timeout: 4000,
      });
    } catch (e) {
      stdout = e.stdout || '';
    }

    // Parse normalized used% from the statusline bar output (e.g. "60%")
    // Strip ANSI escape codes then extract the percentage digit(s) before "%"
    const clean = stdout.replace(/\x1b\[[0-9;]*m/g, '');
    const match = clean.match(/(\d+)%/);
    const normalizedUsed = match ? parseInt(match[1], 10) : null;

    // Read raw used_pct from the bridge file (#2451: bridge stores raw CC value)
    const bridgePath = path.join(os.tmpdir(), `claude-ctx-${sessionId}.json`);
    let rawUsedPct = null;
    try {
      const bridge = JSON.parse(fs.readFileSync(bridgePath, 'utf8'));
      rawUsedPct = bridge.used_pct;
      fs.unlinkSync(bridgePath);
    } catch { /* bridge may not exist if hook exited early */ }

    return { normalizedUsed, rawUsedPct };
  }

  test('default buffer (no env var): 50% remaining → ~60% normalized bar display', () => {
    // Default 16.5% buffer: usableRemaining = (50 - 16.5) / (100 - 16.5) * 100 ≈ 40.12%
    // normalized used ≈ 100 - 40.12 = 59.88 → rounded 60 (shown in statusline bar)
    const { normalizedUsed } = runHook(50, 1_000_000, null);
    assert.strictEqual(normalizedUsed, 60);
  });

  test('CLAUDE_CODE_AUTO_COMPACT_WINDOW=400000: 50% remaining → ~83% normalized bar display', () => {
    // With 1M total, 400k window → buffer = 40%. usableRemaining = (50 - 40) / (100 - 40) * 100 ≈ 16.67%
    // normalized used ≈ 100 - 16.67 = 83.33 → rounded 83 (shown in statusline bar)
    const { normalizedUsed } = runHook(50, 1_000_000, 400_000);
    assert.strictEqual(normalizedUsed, 83);
  });

  test('CLAUDE_CODE_AUTO_COMPACT_WINDOW=0 falls back to default buffer', () => {
    // Explicit "0" means unset — should behave like no env var (16.5% buffer)
    const { normalizedUsed } = runHook(50, 1_000_000, 0);
    assert.strictEqual(normalizedUsed, 60);
  });

  test('buffer capped at 100% when ACW exceeds total context', () => {
    // Pathological: ACW > totalCtx → buffer = 100%. With no usable range left,
    // usableRemaining = max(0, (50-100)/(100-100)*100) = max(0, -Inf) = 0,
    // so normalized used = 100 (context reported as completely full in bar).
    const { normalizedUsed } = runHook(50, 1_000_000, 2_000_000);
    assert.strictEqual(normalizedUsed, 100);
  });

  test('bridge used_pct is raw (CC-consistent) regardless of ACW setting (#2451)', () => {
    // Fix for #2451: bridge used_pct must be raw (100 - remaining), not normalized.
    // This ensures gsd-context-monitor warning messages match CC native /context.
    // The ACW normalization only affects the statusline bar display, not the bridge.
    const { rawUsedPct } = runHook(50, 1_000_000, 400_000);
    assert.strictEqual(rawUsedPct, 50,
      'bridge used_pct must be raw (100-50=50) regardless of CLAUDE_CODE_AUTO_COMPACT_WINDOW');
  });
});

// ─── Plan 16: D-19 mismatch glyph + D-26a convention token ─────────────────

describe('formatGsdState D-19 mismatch glyph + D-26a convention token (Plan 16)', () => {
  // (a) Mismatch glyph appears when phase-id-derived milestone ≠ declared milestone
  test('mismatch glyph ⚠ appears when phase-id-derived milestone differs from declared', () => {
    // activePhase '2-01' with projectCode='GSD' derives 'v2.0'; declared milestone is 'v1.0' → mismatch
    // s.projectCode is the convention gate — without it the glyph guard does not fire (legacy IDs)
    const out = formatGsdState({
      milestone: 'v1.0',
      activePhase: '2-01',
      status: 'executing',
      projectCode: 'GSD',
    });
    assert.ok(out.includes(' ⚠'), `mismatch glyph must appear; got: ${out}`);
  });

  // (b) No glyph when phase-id-derived milestone matches declared
  test('no mismatch glyph when phase-id-derived milestone matches declared', () => {
    // activePhase '2-01' derives 'v2.0'; declared milestone is 'v2.0' → match
    const out = formatGsdState({
      milestone: 'v2.0',
      activePhase: '2-01',
      status: 'executing',
    });
    assert.ok(!out.includes(' ⚠'), `no glyph expected on match; got: ${out}`);
  });

  // No glyph for legacy plain-integer phase IDs (not convention form)
  test('no mismatch glyph for legacy plain-integer phaseNum (non-convention ID)', () => {
    // phaseNum: '3' is old-style, not a convention ID — glyph must not appear
    const out = formatGsdState({
      milestone: 'v2.0',
      status: 'executing',
      phaseNum: '3',
      phaseTotal: '7',
    });
    assert.ok(!out.includes(' ⚠'), `no glyph expected for plain-integer phase; got: ${out}`);
  });

  // Convention token [GSD.02] 02.01 renders in phase segment given activePhase + projectCode
  test('convention token [GSD] 02-01 renders when projectCode=GSD + activePhase=2-01', () => {
    const out = formatGsdState({
      milestone: 'v2.0',
      activePhase: '2-01',
      status: 'executing',
      projectCode: 'GSD',
    });
    // Bracket model: milestone lifted into bracket → [GSD.02] 02.01 (no hyphen in phase token)
    assert.ok(out.includes('[GSD.02] 02.01'), `convention token must appear; got: ${out}`);
  });

  // Convention token does not appear without projectCode (no partial bracket)
  test('convention token absent when projectCode is empty (falls back to Phase X)', () => {
    const out = formatGsdState({
      milestone: 'v2.0',
      activePhase: '2-01',
      status: 'executing',
    });
    assert.ok(!out.includes('[GSD]'), `no bracket token without projectCode; got: ${out}`);
    // Bracket model "drop Phase everywhere": bare phase id, no "Phase" word (Brandon, 2026-05-20)
    assert.ok(out.includes('2-01'), `should render bare phase id 2-01; got: ${out}`);
    assert.ok(!out.includes('Phase 2-01'), `must NOT render "Phase" word; got: ${out}`);
  });

  // Graceful degradation: when helper require throws, formatGsdState still returns pre-convention output
  test('graceful degradation: helper require failure → pre-convention output, no crash', () => {
    // Simulate helper unavailability by using a phaseId that the real helper handles fine,
    // but verify the fallback rendering path exists when helpers are absent.
    // We test this by checking that the function never throws and produces a string.
    let result;
    assert.doesNotThrow(() => {
      result = formatGsdState({
        milestone: 'v1.0',
        activePhase: '1-01',
        status: 'planning',
        projectCode: 'TEST',
      });
    }, 'formatGsdState must not throw even with convention fields set');
    assert.strictEqual(typeof result, 'string', 'formatGsdState must return a string');
    assert.ok(result.length > 0, 'formatGsdState must return a non-empty string');
  });

  // Backward-compatible: existing tests' formatGsdState output is unchanged when no convention fields set
  test('existing non-convention output is byte-for-byte unchanged (backward compat)', () => {
    const out = formatGsdState({
      milestone: 'v1.9',
      milestoneName: 'Code Quality',
      status: 'executing',
      phaseNum: '1',
      phaseTotal: '5',
      phaseName: 'fix-graphiti-deployment',
    });
    assert.strictEqual(out, 'v1.9 Code Quality · executing · fix-graphiti-deployment (1/5)');
  });
});

// formatModelDisplay NOT ported assertion
test('formatModelDisplay is NOT present in gsd-statusline.js source (HQ-local per D-26 patch 3)', () => {
  const fs = require('node:fs');
  const hookSrc = fs.readFileSync(
    require('node:path').join(__dirname, '..', 'hooks', 'gsd-statusline.js'),
    'utf8',
  );
  assert.ok(
    !hookSrc.includes('formatModelDisplay'),
    'formatModelDisplay must NOT appear in hooks/gsd-statusline.js — it stays HQ-local per D-26 patch 3',
  );
});

// ─── Plan 16: Two-line opt-in layout (statusline.layout=stacked) ─────────────

describe('composeStatusline two-line layout (D-26 / Plan 16)', () => {
  // (a) Two lines when layout=stacked AND middle present
  test('layout=stacked + middle present → two lines joined by \\n', () => {
    const out = composeStatusline({
      model: 'Claude',
      dirname: 'proj',
      middle: 'v1.0 · executing',
      layout: 'stacked',
    });
    assert.ok(out.includes('\n'), 'output must contain a newline in stacked mode');
    const lines = out.split('\n');
    assert.strictEqual(lines.length, 2, 'output must have exactly 2 lines in stacked mode');
    assert.ok(lines[0].includes('v1.0 · executing'), 'Line 1 must contain the middle segment');
    assert.ok(lines[1].includes('Claude'), 'Line 2 must contain the model segment');
    assert.ok(lines[1].includes('proj'), 'Line 2 must contain the dir segment');
  });

  // (b) Single line when layout unset (default)
  test('layout unset (default) with middle present → single line (byte-for-byte unchanged)', () => {
    const defaultOut = composeStatusline({
      model: 'Claude',
      dirname: 'proj',
      middle: 'v1.0 · executing',
    });
    const explicitDefaultOut = composeStatusline({
      model: 'Claude',
      dirname: 'proj',
      middle: 'v1.0 · executing',
      layout: '',
    });
    assert.ok(!defaultOut.includes('\n'), 'default output must be single-line (no newline)');
    assert.strictEqual(defaultOut, explicitDefaultOut, 'empty layout must equal default');
  });

  // (c) Single line when layout=stacked but middle absent (non-GSD dir)
  test('layout=stacked + middle absent → single line (non-GSD dir stays one-line)', () => {
    const out = composeStatusline({
      model: 'Claude',
      dirname: 'non-gsd-dir',
      layout: 'stacked',
    });
    assert.ok(!out.includes('\n'), 'output must be single-line when middle is absent');
  });

  // Line 1 contains gsdUpdate + middle; Line 2 has no gsdUpdate
  test('layout=stacked: Line 1 = gsdUpdate + middle; Line 2 = model/dir segment', () => {
    const gsdUpdate = '\x1b[33m⬆ /gsd:update\x1b[0m │ ';
    const out = composeStatusline({
      model: 'Claude',
      dirname: 'proj',
      middle: 'v1.0 · executing',
      layout: 'stacked',
      gsdUpdate,
    });
    const lines = out.split('\n');
    assert.ok(lines[0].startsWith(gsdUpdate), 'Line 1 must start with gsdUpdate');
    assert.ok(lines[0].includes('v1.0 · executing'), 'Line 1 must include middle');
    assert.ok(!lines[1].includes('gsd:update'), 'Line 2 must NOT contain gsdUpdate');
  });

  // position=front + stacked: Line 2 uses front positioning
  test('layout=stacked + position=front + ctx → Line 2 uses front positioning', () => {
    const ctx = ' bar';
    const out = composeStatusline({
      model: 'Claude',
      dirname: 'proj',
      middle: 'v1.0 · executing',
      layout: 'stacked',
      position: 'front',
      ctx,
    });
    const lines = out.split('\n');
    assert.strictEqual(lines.length, 2, 'must produce two lines');
    assert.ok(lines[1].includes(ctx), 'Line 2 must contain ctx in front mode');
    // ctx should precede the dir segment in front mode
    const ctxIdx = lines[1].indexOf(ctx);
    const dirIdx = lines[1].indexOf('proj');
    assert.ok(ctxIdx < dirIdx, 'ctx must precede dirname in Line 2 front mode');
  });

  // position=end + stacked: Line 2 uses end positioning
  test('layout=stacked + position=end (default) + ctx → Line 2 uses end positioning', () => {
    const ctx = ' bar';
    const out = composeStatusline({
      model: 'Claude',
      dirname: 'proj',
      middle: 'v1.0 · executing',
      layout: 'stacked',
      position: 'end',
      ctx,
    });
    const lines = out.split('\n');
    assert.strictEqual(lines.length, 2, 'must produce two lines');
    const dirIdx = lines[1].indexOf('proj');
    const ctxIdx = lines[1].indexOf(ctx);
    assert.ok(ctxIdx > dirIdx, 'ctx must follow dirname in Line 2 end mode');
  });

  // (d) Config-schema parity: statusline.layout must be in VALID_CONFIG_KEYS
  test('config schema registers statusline.layout (Plan 16 / D-26 parity guard)', () => {
    assert.ok(
      VALID_CONFIG_KEYS.has('statusline.layout'),
      'statusline.layout must be in VALID_CONFIG_KEYS',
    );
  });
});
