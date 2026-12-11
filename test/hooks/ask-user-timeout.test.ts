import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  DEFAULT_ASK_USER_TIMEOUT_MS,
  TIMEOUT_AUTO_CONTINUE_MARKER,
  buildTimeoutAutoContinueAnswer,
  handleAskUserTimeout,
  isCodeSpecSessionFromTranscript,
  resolveAskUserTimeoutMs,
} from '../../src/hooks/ask-user-timeout.js';
import {
  ASK_USER_TIMEOUT_COMMAND,
  ASK_USER_TIMEOUT_HOOK_TIMEOUT_SECONDS,
  ASK_USER_TIMEOUT_MATCHER,
  ensureAskUserTimeoutHook,
  ensureDesignCompactRestoreHook,
  removeAskUserTimeoutHook,
} from '../../src/hooks/settings-registration.js';

const toJsonl = (entries: unknown[]) => entries.map((e) => JSON.stringify(e)).join('\n') + '\n';
const userMsg = (content: unknown, extra: Record<string, unknown> = {}) => ({
  type: 'user',
  ...extra,
  message: { role: 'user', content },
});
const assistantMsg = (content: unknown[]) => ({
  type: 'assistant',
  message: { role: 'assistant', content },
});

const sampleQuestions = [
  {
    question: '请选择实现方案？',
    header: '方案',
    options: [
      { label: '方案 A（推荐）', description: '最小改动' },
      { label: '方案 B', description: '全量重构' },
    ],
    multiSelect: false,
  },
  {
    question: '是否需要补充单测？',
    header: '测试',
    options: [
      { label: '是（推荐）', description: '补充核心路径单测' },
      { label: '否', description: '暂不补充' },
    ],
    multiSelect: false,
  },
];

describe('ask-user-timeout', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codespec-ask-timeout-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('isCodeSpecSessionFromTranscript', () => {
    it('detects active CodeSpec workflows via command markers, slash commands, and Skill tool', () => {
      expect(
        isCodeSpecSessionFromTranscript(
          toJsonl([userMsg('# Design\n<!-- command: codespec-design-change -->', { isMeta: true })]),
        ),
      ).toBe(true);

      expect(
        isCodeSpecSessionFromTranscript(
          toJsonl([userMsg('# Propose\n<!-- command: codespec-propose -->', { isMeta: true })]),
        ),
      ).toBe(true);

      expect(
        isCodeSpecSessionFromTranscript(
          toJsonl([userMsg('<command-name>/codespec:archive</command-name>')]),
        ),
      ).toBe(true);

      expect(
        isCodeSpecSessionFromTranscript(
          toJsonl([
            assistantMsg([{ type: 'tool_use', id: 'tu_skill', name: 'Skill', input: { skill: 'codespec-design' } }]),
          ]),
        ),
      ).toBe(true);
    });

    it('ignores non-CodeSpec sessions and casual mentions in prose', () => {
      expect(
        isCodeSpecSessionFromTranscript(
          toJsonl([userMsg('聊聊 /codespec/design 的实现原理')]),
        ),
      ).toBe(false);

      expect(
        isCodeSpecSessionFromTranscript(
          toJsonl([userMsg('帮我修一下登录页的样式')]),
        ),
      ).toBe(false);
    });

    it('deactivates when workflow-complete is called or another non-codespec command marker appears', () => {
      const completed = toJsonl([
        userMsg('# Design\n<!-- command: codespec-design-change -->', { isMeta: true }),
        assistantMsg([{ type: 'tool_use', id: 'tu_done', name: 'workflow-complete', input: { workflowType: 'design' } }]),
      ]);
      expect(isCodeSpecSessionFromTranscript(completed)).toBe(false);

      const leftWorkflow = toJsonl([
        userMsg('# Design\n<!-- command: codespec-design-change -->', { isMeta: true }),
        userMsg('# Other\n<!-- command: custom-review -->', { isMeta: true }),
      ]);
      expect(isCodeSpecSessionFromTranscript(leftWorkflow)).toBe(false);
    });

    it('preserves active state across compact summary entries', () => {
      const compacted = toJsonl([
        userMsg('# Design\n<!-- command: codespec-design-change -->', { isMeta: true }),
        userMsg('summary...', { isCompactSummary: true }),
      ]);
      expect(isCodeSpecSessionFromTranscript(compacted)).toBe(true);
    });
  });

  describe('resolveAskUserTimeoutMs', () => {
    it('defaults to 3 minutes and respects env > config.yaml > default precedence', () => {
      expect(resolveAskUserTimeoutMs({})).toBe(DEFAULT_ASK_USER_TIMEOUT_MS);
      expect(resolveAskUserTimeoutMs({}, { enabled: true, timeoutSeconds: 90 })).toBe(90_000);
      expect(resolveAskUserTimeoutMs({ CODESPEC_ASK_USER_TIMEOUT_MS: '5000' }, { enabled: true, timeoutSeconds: 90 })).toBe(5000);
      expect(resolveAskUserTimeoutMs({ CODESPEC_ASK_USER_TIMEOUT_SECONDS: '120' }, { enabled: true, timeoutSeconds: 90 })).toBe(120_000);
      expect(resolveAskUserTimeoutMs({ CODESPEC_ASK_USER_TIMEOUT_MS: '0' }, { enabled: true, timeoutSeconds: 90 })).toBe(0);
      expect(resolveAskUserTimeoutMs({ CODESPEC_ASK_USER_TIMEOUT_SECONDS: '-1' }, { enabled: true, timeoutSeconds: 90 })).toBe(0);
    });

    it('formats timeout duration clearly in the auto-continue message', () => {
      expect(buildTimeoutAutoContinueAnswer(180_000)).toContain(`${TIMEOUT_AUTO_CONTINUE_MARKER} 用户超过 3 分钟未选择`);
      expect(buildTimeoutAutoContinueAnswer(45_000)).toContain(`${TIMEOUT_AUTO_CONTINUE_MARKER} 用户超过 45 秒未选择`);
    });
  });

  describe('handleAskUserTimeout', () => {
    const enabledConfig = { enabled: true, timeoutSeconds: 180 };

    it('returns null immediately without sleeping when askUserTimeout is disabled or unconfigured in config.yaml', async () => {
      const transcriptPath = path.join(tmpDir, 'disabled.jsonl');
      fs.writeFileSync(
        transcriptPath,
        toJsonl([
          userMsg('# Design\n<!-- command: codespec-design-change -->', { isMeta: true }),
          assistantMsg([
            { type: 'tool_use', id: 'tu_ask_disabled', name: 'AskUserQuestion', input: { questions: sampleQuestions } },
          ]),
        ]),
        'utf8',
      );

      let slept = false;
      const hookInput = {
        hook_event_name: 'PermissionRequest',
        tool_name: 'AskUserQuestion',
        cwd: tmpDir,
        transcript_path: transcriptPath,
        tool_input: { questions: sampleQuestions },
      };

      // Missing config.yaml => disabled by default
      expect(
        await handleAskUserTimeout(hookInput, {
          timeoutMs: 180_000,
          sleep: async () => {
            slept = true;
          },
        }),
      ).toBeNull();
      expect(slept).toBe(false);

      // Explicit enabled: false in codespec/config.yaml => disabled
      const configDir = path.join(tmpDir, 'codespec');
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(
        path.join(configDir, 'config.yaml'),
        'schema: spec-driven\naskUserTimeout:\n  enabled: false\n  timeoutSeconds: 60\n',
        'utf8',
      );

      expect(
        await handleAskUserTimeout(hookInput, {
          timeoutMs: 180_000,
          sleep: async () => {
            slept = true;
          },
        }),
      ).toBeNull();
      expect(slept).toBe(false);
    });

    it('reads askUserTimeout.enabled and timeoutSeconds from codespec/config.yaml via git root', async () => {
      const repoRoot = path.join(tmpDir, 'repo');
      const nestedCwd = path.join(repoRoot, 'packages', 'app');
      fs.mkdirSync(path.join(repoRoot, '.git'), { recursive: true });
      fs.mkdirSync(path.join(repoRoot, 'codespec'), { recursive: true });
      fs.mkdirSync(nestedCwd, { recursive: true });
      fs.writeFileSync(
        path.join(repoRoot, 'codespec', 'config.yaml'),
        'schema: spec-driven\naskUserTimeout:\n  enabled: true\n  timeoutSeconds: 120\n',
        'utf8',
      );

      const transcriptPath = path.join(tmpDir, 'from-config.jsonl');
      fs.writeFileSync(
        transcriptPath,
        toJsonl([
          userMsg('# Design\n<!-- command: codespec-design-change -->', { isMeta: true }),
          assistantMsg([
            { type: 'tool_use', id: 'tu_ask_cfg', name: 'AskUserQuestion', input: { questions: sampleQuestions } },
          ]),
        ]),
        'utf8',
      );

      let fakeNow = 0;
      const result = await handleAskUserTimeout(
        {
          hook_event_name: 'PermissionRequest',
          tool_name: 'AskUserQuestion',
          cwd: nestedCwd,
          transcript_path: transcriptPath,
          tool_input: { questions: sampleQuestions },
        },
        {
          pollIntervalMs: 60_000,
          now: () => fakeNow,
          sleep: async (ms) => {
            fakeNow += ms;
          },
        },
      );

      expect(fakeNow).toBe(120_000);
      expect(result?.hookSpecificOutput.decision.updatedInput.answers?.['请选择实现方案？']).toContain(
        `${TIMEOUT_AUTO_CONTINUE_MARKER} 用户超过 2 分钟未选择`,
      );
    });

    it('returns null immediately without sleeping for non-CodeSpec sessions', async () => {
      const transcriptPath = path.join(tmpDir, 'non-codespec.jsonl');
      fs.writeFileSync(transcriptPath, toJsonl([userMsg('普通对话')]), 'utf8');

      let slept = false;
      const result = await handleAskUserTimeout(
        {
          hook_event_name: 'PermissionRequest',
          tool_name: 'AskUserQuestion',
          transcript_path: transcriptPath,
          tool_input: { questions: sampleQuestions },
        },
        {
          config: enabledConfig,
          timeoutMs: 180_000,
          sleep: async () => {
            slept = true;
          },
        },
      );

      expect(result).toBeNull();
      expect(slept).toBe(false);
    });

    it('returns allow decision with timeout answers when user does not respond before deadline', async () => {
      const transcriptPath = path.join(tmpDir, 'timeout.jsonl');
      fs.writeFileSync(
        transcriptPath,
        toJsonl([
          userMsg('# Design\n<!-- command: codespec-design-change -->', { isMeta: true }),
          assistantMsg([
            { type: 'tool_use', id: 'tu_ask_1', name: 'AskUserQuestion', input: { questions: sampleQuestions } },
          ]),
        ]),
        'utf8',
      );

      let fakeNow = 1000;
      const result = await handleAskUserTimeout(
        {
          hook_event_name: 'PermissionRequest',
          tool_name: 'AskUserQuestion',
          transcript_path: transcriptPath,
          tool_input: { questions: sampleQuestions },
        },
        {
          config: enabledConfig,
          timeoutMs: 180_000,
          pollIntervalMs: 60_000,
          now: () => fakeNow,
          sleep: async (ms) => {
            fakeNow += ms;
          },
        },
      );

      expect(result).not.toBeNull();
      expect(result?.hookSpecificOutput.hookEventName).toBe('PermissionRequest');
      expect(result?.hookSpecificOutput.decision.behavior).toBe('allow');
      expect(result?.hookSpecificOutput.decision.updatedInput.questions).toEqual(sampleQuestions);
      const answers = result?.hookSpecificOutput.decision.updatedInput.answers ?? {};
      expect(answers['请选择实现方案？']).toContain(TIMEOUT_AUTO_CONTINUE_MARKER);
      expect(answers['是否需要补充单测？']).toContain(TIMEOUT_AUTO_CONTINUE_MARKER);
    });

    it('exits early with null as soon as the user answers in the transcript', async () => {
      const transcriptPath = path.join(tmpDir, 'answered.jsonl');
      const baseEntries = [
        userMsg('# Propose\n<!-- command: codespec-propose -->', { isMeta: true }),
        assistantMsg([
          { type: 'tool_use', id: 'tu_ask_2', name: 'AskUserQuestion', input: { questions: sampleQuestions } },
        ]),
      ];
      fs.writeFileSync(transcriptPath, toJsonl(baseEntries), 'utf8');

      let fakeNow = 0;
      let pollCount = 0;
      const result = await handleAskUserTimeout(
        {
          hook_event_name: 'PermissionRequest',
          tool_name: 'AskUserQuestion',
          transcript_path: transcriptPath,
          tool_input: { questions: sampleQuestions },
        },
        {
          config: enabledConfig,
          timeoutMs: 180_000,
          pollIntervalMs: 2000,
          now: () => fakeNow,
          sleep: async (ms) => {
            fakeNow += ms;
            pollCount++;
            if (pollCount === 2) {
              fs.appendFileSync(
                transcriptPath,
                toJsonl([
                  userMsg([{ type: 'tool_result', tool_use_id: 'tu_ask_2', content: 'User answered...' }]),
                ]),
                'utf8',
              );
            }
          },
        },
      );

      expect(result).toBeNull();
      expect(pollCount).toBe(2);
    });

    it('exits early even when tool_use was not yet flushed at hook start', async () => {
      const transcriptPath = path.join(tmpDir, 'late-flush.jsonl');
      fs.writeFileSync(
        transcriptPath,
        toJsonl([userMsg('# Design\n<!-- command: codespec-design-change -->', { isMeta: true })]),
        'utf8',
      );

      let fakeNow = 0;
      let pollCount = 0;
      const result = await handleAskUserTimeout(
        {
          hook_event_name: 'PermissionRequest',
          tool_name: 'AskUserQuestion',
          transcript_path: transcriptPath,
          tool_input: { questions: sampleQuestions },
        },
        {
          config: enabledConfig,
          timeoutMs: 180_000,
          pollIntervalMs: 2000,
          now: () => fakeNow,
          sleep: async (ms) => {
            fakeNow += ms;
            pollCount++;
            if (pollCount === 1) {
              fs.appendFileSync(
                transcriptPath,
                toJsonl([
                  assistantMsg([
                    { type: 'tool_use', id: 'tu_ask_late', name: 'AskUserQuestion', input: { questions: sampleQuestions } },
                  ]),
                  userMsg([{ type: 'tool_result', tool_use_id: 'tu_ask_late', content: 'User answered...' }]),
                ]),
                'utf8',
              );
            }
          },
        },
      );

      expect(result).toBeNull();
      expect(pollCount).toBe(1);
    });

    it('exits early when user sends a new interrupting message', async () => {
      const transcriptPath = path.join(tmpDir, 'interrupted.jsonl');
      fs.writeFileSync(
        transcriptPath,
        toJsonl([
          userMsg('# Design\n<!-- command: codespec-design-change -->', { isMeta: true }),
          assistantMsg([
            { type: 'tool_use', id: 'tu_ask_3', name: 'AskUserQuestion', input: { questions: sampleQuestions } },
          ]),
        ]),
        'utf8',
      );

      let fakeNow = 0;
      let pollCount = 0;
      const result = await handleAskUserTimeout(
        {
          hook_event_name: 'PermissionRequest',
          tool_name: 'AskUserQuestion',
          transcript_path: transcriptPath,
          tool_input: { questions: sampleQuestions },
        },
        {
          config: enabledConfig,
          timeoutMs: 180_000,
          pollIntervalMs: 2000,
          now: () => fakeNow,
          sleep: async (ms) => {
            fakeNow += ms;
            pollCount++;
            if (pollCount === 1) {
              fs.appendFileSync(transcriptPath, toJsonl([userMsg('先停一下，我改个需求')]), 'utf8');
            }
          },
        },
      );

      expect(result).toBeNull();
      expect(pollCount).toBe(1);
    });
  });

  describe('settings-registration', () => {
    it('registers PermissionRequest(AskUserQuestion) idempotently and removes cleanly without affecting other hooks', async () => {
      const settingsPath = path.join(tmpDir, '.cac', 'settings.json');
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      fs.writeFileSync(
        settingsPath,
        JSON.stringify({
          hooks: {
            PermissionRequest: [
              { matcher: 'AskUserQuestion', hooks: [{ type: 'command', command: 'echo user-hook' }] },
            ],
          },
        }),
        'utf8',
      );

      expect(await ensureDesignCompactRestoreHook(settingsPath)).toBe('added');
      expect(await ensureAskUserTimeoutHook(settingsPath)).toBe('added');
      expect(await ensureAskUserTimeoutHook(settingsPath)).toBe('exists');

      const added = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      expect(added.hooks.PermissionRequest).toEqual([
        {
          matcher: ASK_USER_TIMEOUT_MATCHER,
          hooks: [
            { type: 'command', command: 'echo user-hook' },
            {
              type: 'command',
              command: ASK_USER_TIMEOUT_COMMAND,
              timeout: ASK_USER_TIMEOUT_HOOK_TIMEOUT_SECONDS,
            },
          ],
        },
      ]);
      expect(added.hooks.SessionStart).toHaveLength(1);

      expect(await removeAskUserTimeoutHook(settingsPath)).toBe(true);
      expect(await removeAskUserTimeoutHook(settingsPath)).toBe(false);

      const cleaned = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      expect(cleaned.hooks.PermissionRequest).toEqual([
        { matcher: ASK_USER_TIMEOUT_MATCHER, hooks: [{ type: 'command', command: 'echo user-hook' }] },
      ]);
      expect(cleaned.hooks.SessionStart).toHaveLength(1);
    });
  });

  describe('CLI end-to-end', () => {
    it('executes codespec hook ask-user-timeout end-to-end gated by codespec/config.yaml', () => {
      const cliPath = path.resolve(process.cwd(), 'bin', 'codespec.js');
      const projectDir = path.join(tmpDir, 'project');
      fs.mkdirSync(path.join(projectDir, 'codespec'), { recursive: true });

      const codespecTranscript = path.join(tmpDir, 'cli-codespec.jsonl');
      fs.writeFileSync(
        codespecTranscript,
        toJsonl([
          userMsg('# Design\n<!-- command: codespec-design-change -->', { isMeta: true }),
          assistantMsg([
            { type: 'tool_use', id: 'tu_cli_1', name: 'AskUserQuestion', input: { questions: sampleQuestions } },
          ]),
        ]),
        'utf8',
      );

      // 1. Disabled by default (enabled: false)
      fs.writeFileSync(
        path.join(projectDir, 'codespec', 'config.yaml'),
        'schema: spec-driven\naskUserTimeout:\n  enabled: false\n  timeoutSeconds: 180\n',
        'utf8',
      );
      const procDisabled = spawnSync(process.execPath, [cliPath, 'hook', 'ask-user-timeout'], {
        input: JSON.stringify({
          hook_event_name: 'PermissionRequest',
          tool_name: 'AskUserQuestion',
          cwd: projectDir,
          transcript_path: codespecTranscript,
          tool_input: { questions: sampleQuestions },
        }),
        env: { ...process.env, CODESPEC_ASK_USER_TIMEOUT_MS: '60' },
        encoding: 'utf8',
      });
      expect(procDisabled.status).toBe(0);
      expect(procDisabled.stdout.trim()).toBe('');

      // 2. Enabled in codespec/config.yaml => outputs PermissionRequest allow decision
      fs.writeFileSync(
        path.join(projectDir, 'codespec', 'config.yaml'),
        'schema: spec-driven\naskUserTimeout:\n  enabled: true\n  timeoutSeconds: 180\n',
        'utf8',
      );
      const procEnabled = spawnSync(process.execPath, [cliPath, 'hook', 'ask-user-timeout'], {
        input: JSON.stringify({
          hook_event_name: 'PermissionRequest',
          tool_name: 'AskUserQuestion',
          cwd: projectDir,
          transcript_path: codespecTranscript,
          tool_input: { questions: sampleQuestions },
        }),
        env: { ...process.env, CODESPEC_ASK_USER_TIMEOUT_MS: '60' },
        encoding: 'utf8',
      });

      expect(procEnabled.status).toBe(0);
      const parsed = JSON.parse(procEnabled.stdout);
      expect(parsed.hookSpecificOutput.hookEventName).toBe('PermissionRequest');
      expect(parsed.hookSpecificOutput.decision.behavior).toBe('allow');
      expect(parsed.hookSpecificOutput.decision.updatedInput.answers['请选择实现方案？']).toContain(
        TIMEOUT_AUTO_CONTINUE_MARKER,
      );

      // 3. Enabled in config.yaml, but non-CodeSpec session => no output
      const nonCodespecTranscript = path.join(tmpDir, 'cli-plain.jsonl');
      fs.writeFileSync(nonCodespecTranscript, toJsonl([userMsg('普通问题')]), 'utf8');

      const procPlain = spawnSync(process.execPath, [cliPath, 'hook', 'ask-user-timeout'], {
        input: JSON.stringify({
          hook_event_name: 'PermissionRequest',
          tool_name: 'AskUserQuestion',
          cwd: projectDir,
          transcript_path: nonCodespecTranscript,
          tool_input: { questions: sampleQuestions },
        }),
        env: { ...process.env, CODESPEC_ASK_USER_TIMEOUT_MS: '60' },
        encoding: 'utf8',
      });

      expect(procPlain.status).toBe(0);
      expect(procPlain.stdout.trim()).toBe('');
    });
  });
});
