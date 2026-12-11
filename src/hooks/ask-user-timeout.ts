/**
 * PermissionRequest (matcher: "AskUserQuestion") hook handler for CodeSpec workflows.
 *
 * Races against CodeAgent's interactive AskUserQuestion prompt:
 * - Only activates when the session transcript indicates an active CodeSpec workflow.
 * - Polls the transcript while waiting so if the user answers/rejects before the timeout,
 *   the hook exits promptly without lingering in the background.
 * - If the user has not responded after the timeout (default 3 minutes), returns an `allow`
 *   decision with `updatedInput.answers` populated so CodeAgent dismisses the dialog and
 *   instructs the model to proceed with its recommended default.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { readProjectConfig, type AskUserTimeoutConfig } from '../core/project-config.js';
import { resolveCodespecRoot } from '../utils/project-root.js';

export const DEFAULT_ASK_USER_TIMEOUT_MS = 3 * 60 * 1000;
export const DEFAULT_POLL_INTERVAL_MS = 2000;
export const TIMEOUT_AUTO_CONTINUE_MARKER = '[TIMEOUT_AUTO_CONTINUE]';

const COMMAND_MARKER_RE = /<!--\s*command:\s*([a-z0-9_-]+)\s*-->/gi;
const CODESPEC_MARKER_PREFIX_RE = /^(?:codespec|opsx)-/i;
const CODESPEC_CMD_TAG_RE = /^\/?(?:codespec|opsx)[:/-][a-z0-9_-]+$/i;
const CODESPEC_SLASH_LINE_RE = /^\s*\/(?:codespec|opsx)[:/-][a-z0-9_-]+(?:\s|$)/i;
const CODESPEC_SKILL_RE = /^(?:codespec|opsx)[-:]/i;

export interface AskUserQuestionOption {
  label: string;
  description?: string;
  preview?: string;
}

export interface AskUserQuestionItem {
  question: string;
  header?: string;
  options?: AskUserQuestionOption[];
  multiSelect?: boolean;
}

export interface AskUserQuestionToolInput {
  questions?: AskUserQuestionItem[];
  answers?: Record<string, string>;
  annotations?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface PermissionRequestHookInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  permission_mode?: string;
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: AskUserQuestionToolInput;
}

export interface PermissionRequestHookOutput {
  hookSpecificOutput: {
    hookEventName: 'PermissionRequest';
    decision: {
      behavior: 'allow';
      updatedInput: AskUserQuestionToolInput;
    };
  };
}

export interface AskUserTimeoutOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
  config?: AskUserTimeoutConfig | null;
  readConfig?: (cwd?: string) => AskUserTimeoutConfig | null;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  readTranscript?: (transcriptPath: string) => string | null;
}

interface ContentBlock {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
}

interface TranscriptEntry {
  type?: string;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  message?: {
    role?: string;
    content?: unknown;
  };
}

interface AskToolUseRecord {
  id: string;
  questionsKey: string;
}

interface TranscriptAskState {
  isCodeSpecSession: boolean;
  askToolUses: AskToolUseRecord[];
  toolResultIds: Set<string>;
  nonMetaUserTextCount: number;
}

function getEntryText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(
      (b): b is { type: string; text: string } =>
        Boolean(
          b &&
            typeof b === 'object' &&
            (b as ContentBlock).type === 'text' &&
            typeof (b as ContentBlock).text === 'string',
        ),
    )
    .map((b) => b.text)
    .join('\n');
}

function extractXmlTag(text: string, tag: string): string | null {
  const m = text.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return m ? m[1] : null;
}

function extractLastCommandMarker(text: string): string | null {
  let last: string | null = null;
  let m: RegExpExecArray | null;
  COMMAND_MARKER_RE.lastIndex = 0;
  while ((m = COMMAND_MARKER_RE.exec(text)) !== null) {
    last = m[1].toLowerCase();
  }
  return last;
}

function isCodeSpecSlashUserMessage(text: string): boolean {
  const cmdTag = (extractXmlTag(text, 'command-name') ?? extractXmlTag(text, 'command-message') ?? '').trim();
  if (cmdTag) {
    return CODESPEC_CMD_TAG_RE.test(cmdTag);
  }
  return CODESPEC_SLASH_LINE_RE.test(text);
}

function buildQuestionsKey(questions: unknown): string {
  if (!Array.isArray(questions)) return '';
  return questions
    .map((q) => (q && typeof q === 'object' && typeof (q as { question?: unknown }).question === 'string'
      ? (q as { question: string }).question
      : ''))
    .filter(Boolean)
    .join('\u0000');
}

function inspectTranscriptState(jsonlContent: string): TranscriptAskState {
  let active = false;
  const askToolUses: AskToolUseRecord[] = [];
  const toolResultIds = new Set<string>();
  let nonMetaUserTextCount = 0;

  for (const line of jsonlContent.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let entry: TranscriptEntry;
    try {
      entry = JSON.parse(trimmed) as TranscriptEntry;
    } catch {
      continue;
    }

    if (entry.type === 'user') {
      const content = entry.message?.content;

      if (Array.isArray(content)) {
        for (const rawBlock of content) {
          if (!rawBlock || typeof rawBlock !== 'object') continue;
          const block = rawBlock as ContentBlock;
          if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
            toolResultIds.add(block.tool_use_id);
          }
        }
      }

      if (entry.isCompactSummary) continue;

      const text = getEntryText(content);
      if (text) {
        if (!entry.isMeta) {
          nonMetaUserTextCount++;
        }

        const marker = extractLastCommandMarker(text);
        if (marker !== null) {
          active = CODESPEC_MARKER_PREFIX_RE.test(marker);
          continue;
        }

        if (!entry.isMeta && isCodeSpecSlashUserMessage(text)) {
          active = true;
        }
      }
      continue;
    }

    if (entry.type === 'assistant' && Array.isArray(entry.message?.content)) {
      for (const rawBlock of entry.message.content) {
        if (!rawBlock || typeof rawBlock !== 'object') continue;
        const block = rawBlock as ContentBlock;
        if (block.type !== 'tool_use') continue;

        if (block.name === 'AskUserQuestion' && typeof block.id === 'string') {
          askToolUses.push({
            id: block.id,
            questionsKey: buildQuestionsKey(block.input?.questions),
          });
        } else if (block.name === 'Skill') {
          const skillName = typeof block.input?.skill === 'string' ? block.input.skill.trim() : '';
          if (CODESPEC_SKILL_RE.test(skillName)) {
            active = true;
          }
        } else if (block.name === 'workflow-complete') {
          active = false;
        }
      }
    }
  }

  return {
    isCodeSpecSession: active,
    askToolUses,
    toolResultIds,
    nonMetaUserTextCount,
  };
}

export function isCodeSpecSessionFromTranscript(jsonlContent: string): boolean {
  return inspectTranscriptState(jsonlContent).isCodeSpecSession;
}

export function loadAskUserTimeoutConfig(cwd?: string): AskUserTimeoutConfig | null {
  const startDir = cwd ? path.resolve(cwd) : process.cwd();
  const rootDir = resolveCodespecRoot(startDir);
  const rootConfig = readProjectConfig(rootDir);
  if (rootConfig?.askUserTimeout) {
    return rootConfig.askUserTimeout;
  }
  if (rootDir !== startDir) {
    const localConfig = readProjectConfig(startDir);
    if (localConfig?.askUserTimeout) {
      return localConfig.askUserTimeout;
    }
  }
  return null;
}

export function resolveAskUserTimeoutMs(
  env: NodeJS.ProcessEnv = process.env,
  config?: AskUserTimeoutConfig | null,
): number {
  const rawMs = env.CODESPEC_ASK_USER_TIMEOUT_MS?.trim();
  if (rawMs !== undefined && rawMs !== '') {
    const parsed = Number(rawMs);
    if (Number.isFinite(parsed)) {
      return parsed <= 0 ? 0 : Math.floor(parsed);
    }
  }

  const rawSec = env.CODESPEC_ASK_USER_TIMEOUT_SECONDS?.trim();
  if (rawSec !== undefined && rawSec !== '') {
    const parsed = Number(rawSec);
    if (Number.isFinite(parsed)) {
      return parsed <= 0 ? 0 : Math.floor(parsed * 1000);
    }
  }

  if (
    typeof config?.timeoutSeconds === 'number' &&
    Number.isFinite(config.timeoutSeconds) &&
    config.timeoutSeconds > 0
  ) {
    return Math.floor(config.timeoutSeconds * 1000);
  }

  return DEFAULT_ASK_USER_TIMEOUT_MS;
}

export function buildTimeoutAutoContinueAnswer(timeoutMs: number): string {
  const seconds = Math.max(1, Math.round(timeoutMs / 1000));
  const durationLabel =
    seconds >= 60 && seconds % 60 === 0 ? `${seconds / 60} 分钟` : `${seconds} 秒`;
  return `${TIMEOUT_AUTO_CONTINUE_MARKER} 用户超过 ${durationLabel}未选择（可能暂时离开）。请直接采用你推荐的合理默认方案继续向下执行后续步骤，不要再次阻塞等待用户，并将本次超时自动决策记录在对应文档（如待确认项或设计说明）中，供用户后续审阅。`;
}

export function buildTimeoutAllowOutput(
  toolInput: AskUserQuestionToolInput,
  timeoutMs: number,
): PermissionRequestHookOutput {
  const answerText = buildTimeoutAutoContinueAnswer(timeoutMs);
  const answers: Record<string, string> = { ...(toolInput.answers ?? {}) };

  for (const item of toolInput.questions ?? []) {
    if (typeof item?.question === 'string' && item.question.length > 0 && !answers[item.question]) {
      answers[item.question] = answerText;
    }
  }

  return {
    hookSpecificOutput: {
      hookEventName: 'PermissionRequest',
      decision: {
        behavior: 'allow',
        updatedInput: {
          ...toolInput,
          answers,
        },
      },
    },
  };
}

function defaultReadTranscript(transcriptPath: string): string | null {
  try {
    return fs.readFileSync(transcriptPath, 'utf8');
  } catch {
    return null;
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findUnresolvedAskToolUseId(
  state: TranscriptAskState,
  targetQuestionsKey: string,
  excludeIds?: Set<string>,
): string | null {
  let fallbackId: string | null = null;
  for (let i = state.askToolUses.length - 1; i >= 0; i--) {
    const record = state.askToolUses[i];
    if (excludeIds?.has(record.id)) continue;
    if (state.toolResultIds.has(record.id)) continue;
    if (targetQuestionsKey && record.questionsKey === targetQuestionsKey) {
      return record.id;
    }
    if (!fallbackId) {
      fallbackId = record.id;
    }
  }
  return fallbackId;
}

function findNewlyResolvedMatchingAskToolUse(
  state: TranscriptAskState,
  targetQuestionsKey: string,
  initialAskToolUseIds: Set<string>,
): boolean {
  for (let i = state.askToolUses.length - 1; i >= 0; i--) {
    const record = state.askToolUses[i];
    if (initialAskToolUseIds.has(record.id)) continue;
    if (!state.toolResultIds.has(record.id)) continue;
    if (!targetQuestionsKey || record.questionsKey === targetQuestionsKey) {
      return true;
    }
  }
  return false;
}

export async function handleAskUserTimeout(
  hookInput: PermissionRequestHookInput,
  options: AskUserTimeoutOptions = {},
): Promise<PermissionRequestHookOutput | null> {
  if (hookInput.hook_event_name && hookInput.hook_event_name !== 'PermissionRequest') {
    return null;
  }
  if (hookInput.tool_name && hookInput.tool_name !== 'AskUserQuestion') {
    return null;
  }

  const toolInput = hookInput.tool_input;
  if (!toolInput || !Array.isArray(toolInput.questions) || toolInput.questions.length === 0) {
    return null;
  }
  if (!hookInput.transcript_path) {
    return null;
  }

  const projectTimeoutConfig = options.readConfig
    ? options.readConfig(hookInput.cwd)
    : 'config' in options
      ? (options.config ?? null)
      : loadAskUserTimeoutConfig(hookInput.cwd);

  if (projectTimeoutConfig?.enabled !== true) {
    return null;
  }

  const timeoutMs = options.timeoutMs ?? resolveAskUserTimeoutMs(process.env, projectTimeoutConfig);
  if (timeoutMs <= 0) {
    return null;
  }

  const pollIntervalMs = Math.max(10, options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const readTranscript = options.readTranscript ?? defaultReadTranscript;

  const initialJsonl = readTranscript(hookInput.transcript_path);
  if (!initialJsonl) {
    return null;
  }

  const initialState = inspectTranscriptState(initialJsonl);
  if (!initialState.isCodeSpecSession) {
    return null;
  }

  const targetQuestionsKey = buildQuestionsKey(toolInput.questions);
  const initialAskToolUseIds = new Set(initialState.askToolUses.map((u) => u.id));
  const initialNonMetaUserTextCount = initialState.nonMetaUserTextCount;
  let trackedToolUseId = findUnresolvedAskToolUseId(initialState, targetQuestionsKey);

  const isResolvedOrSuperseded = (state: TranscriptAskState): boolean => {
    if (!state.isCodeSpecSession) return true;
    if (state.nonMetaUserTextCount > initialNonMetaUserTextCount) return true;

    if (trackedToolUseId) {
      return state.toolResultIds.has(trackedToolUseId);
    }

    if (findNewlyResolvedMatchingAskToolUse(state, targetQuestionsKey, initialAskToolUseIds)) {
      return true;
    }

    const newlyAppearedId = findUnresolvedAskToolUseId(
      state,
      targetQuestionsKey,
      initialAskToolUseIds,
    );
    if (newlyAppearedId) {
      trackedToolUseId = newlyAppearedId;
    }

    return false;
  };

  const deadline = now() + timeoutMs;

  while (true) {
    const remaining = deadline - now();
    if (remaining <= 0) break;

    await sleep(Math.min(pollIntervalMs, remaining));

    const currentJsonl = readTranscript(hookInput.transcript_path);
    if (currentJsonl === null) continue;

    const currentState = inspectTranscriptState(currentJsonl);
    if (isResolvedOrSuperseded(currentState)) {
      return null;
    }
  }

  // Final check right before emitting decision to minimize race with a last-moment answer
  const finalJsonl = readTranscript(hookInput.transcript_path);
  if (finalJsonl !== null) {
    const finalState = inspectTranscriptState(finalJsonl);
    if (isResolvedOrSuperseded(finalState)) {
      return null;
    }
  }

  return buildTimeoutAllowOutput(toolInput, timeoutMs);
}

export async function runAskUserTimeoutFromStdin(
  stdin: NodeJS.ReadableStream = process.stdin,
  stdout: NodeJS.WritableStream = process.stdout,
  options: AskUserTimeoutOptions = {},
): Promise<boolean> {
  const chunks: Buffer[] = [];
  for await (const chunk of stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return false;

  let parsed: PermissionRequestHookInput;
  try {
    parsed = JSON.parse(raw) as PermissionRequestHookInput;
  } catch {
    return false;
  }

  const result = await handleAskUserTimeout(parsed, options);
  if (!result) return false;

  stdout.write(JSON.stringify(result) + '\n');
  return true;
}
