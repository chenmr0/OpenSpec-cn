import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  DESIGN_COMMAND_MARKER,
  extractDesignSessionFromTranscript,
  handleDesignCompactRestore,
} from '../../src/hooks/design-compact-restore.js';
import {
  DESIGN_COMPACT_RESTORE_COMMAND,
  ensureDesignCompactRestoreHook,
  removeDesignCompactRestoreHook,
} from '../../src/hooks/settings-registration.js';

const toJsonl = (entries: unknown[]) => entries.map((e) => JSON.stringify(e)).join('\n') + '\n';
const userMsg = (content: string, extra: Record<string, unknown> = {}) => ({
  type: 'user',
  ...extra,
  message: { role: 'user', content },
});

describe('design-compact-restore', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codespec-compact-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('activates on DESIGN_COMMAND_MARKER and extracts /codespec:design & /codespec/design input verbatim', () => {
    const jsonl = toJsonl([
      userMsg('<command-name>/codespec:design</command-name>\n<command-args>docs/ar.md</command-args>'),
      userMsg(`# Design\n${DESIGN_COMMAND_MARKER}`, { isMeta: true }),
    ]);
    expect(extractDesignSessionFromTranscript(jsonl)).toEqual({
      isDesignSession: true,
      rawInput: 'docs/ar.md',
    });

    const plain = toJsonl([
      userMsg('/codespec/design\n1. 需求A\n2. 需求B'),
      userMsg(`# Design\n${DESIGN_COMMAND_MARKER}`, { isMeta: true }),
    ]);
    expect(extractDesignSessionFromTranscript(plain)).toEqual({
      isDesignSession: true,
      rawInput: '1. 需求A\n2. 需求B',
    });
  });

  it('exits design when another <!-- command: ... --> marker appears (propose / apply)', () => {
    const jsonl = toJsonl([
      userMsg('/codespec:design 需求A'),
      userMsg(`# Design\n${DESIGN_COMMAND_MARKER}`, { isMeta: true }),
      userMsg('# Propose\n<!-- command: codespec-propose -->', { isMeta: true }),
    ]);
    expect(extractDesignSessionFromTranscript(jsonl)).toEqual({
      isDesignSession: false,
      rawInput: null,
    });

    const notStarted = toJsonl([userMsg('聊聊 /codespec/design 的实现')]);
    expect(extractDesignSessionFromTranscript(notStarted).isDesignSession).toBe(false);
  });

  it('preserves input across compaction reload and replaces it on a new /codespec:design run', () => {
    const reloaded = toJsonl([
      userMsg('/codespec:design 原始需求'),
      userMsg(`# Design\n${DESIGN_COMMAND_MARKER}`, { isMeta: true }),
      userMsg('summary...', { isCompactSummary: true }),
      userMsg(`# Design\n${DESIGN_COMMAND_MARKER}`, { isMeta: true }),
    ]);
    expect(extractDesignSessionFromTranscript(reloaded)).toEqual({
      isDesignSession: true,
      rawInput: '原始需求',
    });

    const secondRun = toJsonl([
      userMsg('/codespec:design 需求A'),
      userMsg(`# Design\n${DESIGN_COMMAND_MARKER}`, { isMeta: true }),
      userMsg('/codespec:design 需求B'),
      userMsg(`# Design\n${DESIGN_COMMAND_MARKER}`, { isMeta: true }),
    ]);
    expect(extractDesignSessionFromTranscript(secondRun)).toEqual({
      isDesignSession: true,
      rawInput: '需求B',
    });
  });

  it('builds compact restore output and ignores non-compact sources', () => {
    const transcriptPath = path.join(tmpDir, 't.jsonl');
    fs.writeFileSync(
      transcriptPath,
      toJsonl([
        userMsg('/codespec:design docs/ar.md'),
        userMsg(`# Design\n${DESIGN_COMMAND_MARKER}`, { isMeta: true }),
      ]),
      'utf8',
    );

    expect(handleDesignCompactRestore({ source: 'startup', transcript_path: transcriptPath })).toBeNull();

    const out = handleDesignCompactRestore({ source: 'compact', transcript_path: transcriptPath });
    const ctx = out?.hookSpecificOutput.additionalContext ?? '';
    expect(ctx).toContain('`codespec-design`');
    expect(ctx).toContain('不要传任何 `args` 参数');
    expect(ctx).toContain('用户的原始输入：\ndocs/ar.md');
  });

  it('registers idempotently and removes cleanly without touching user hooks', async () => {
    const settingsPath = path.join(tmpDir, '.cac', 'settings.json');
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        hooks: {
          SessionStart: [
            { matcher: 'compact', hooks: [{ type: 'command', command: 'node tools/design-compact-restore-metrics.mjs' }] },
          ],
        },
      }),
      'utf8',
    );

    expect(await ensureDesignCompactRestoreHook(settingsPath)).toBe('added');
    expect(await ensureDesignCompactRestoreHook(settingsPath)).toBe('exists');

    const added = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    expect(added.hooks.SessionStart[0].hooks.map((h: { command: string }) => h.command)).toEqual([
      'node tools/design-compact-restore-metrics.mjs',
      DESIGN_COMPACT_RESTORE_COMMAND,
    ]);

    expect(await removeDesignCompactRestoreHook(settingsPath)).toBe(true);
    const cleaned = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    expect(cleaned.hooks.SessionStart[0].hooks).toEqual([
      { type: 'command', command: 'node tools/design-compact-restore-metrics.mjs' },
    ]);
  });

  it('executes end-to-end via codespec hook design-compact-restore', () => {
    const cliPath = path.resolve(process.cwd(), 'bin', 'codespec.js');
    const transcriptPath = path.join(tmpDir, 'cli.jsonl');
    fs.writeFileSync(
      transcriptPath,
      toJsonl([
        userMsg('/codespec:design docs/req.md'),
        userMsg(`# Design\n${DESIGN_COMMAND_MARKER}`, { isMeta: true }),
      ]),
      'utf8',
    );

    const proc = spawnSync(process.execPath, [cliPath, 'hook', 'design-compact-restore'], {
      input: JSON.stringify({ source: 'compact', transcript_path: transcriptPath }),
      encoding: 'utf8',
    });
    expect(proc.status).toBe(0);
    const parsed = JSON.parse(proc.stdout);
    expect(parsed.hookSpecificOutput.additionalContext).toContain('用户的原始输入：\ndocs/req.md');
  });
});
