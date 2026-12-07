/**
 * SessionStart (matcher: "compact") hook handler for CodeSpec Design workflow.
 *
 * Determines active workflow solely by CodeSpec's `<!-- command: ... -->` markers:
 * - `<!-- command: codespec-design-change -->` => active design workflow.
 * - Any other `<!-- command: ... -->` (e.g. `codespec-propose`, `codespec-apply-change`)
 *   => left design workflow.
 */

import * as fs from 'node:fs';

export const DESIGN_COMMAND_MARKER = '<!-- command: codespec-design-change -->';
export const DESIGN_SKILL_NAME = 'codespec-design';

const COMMAND_MARKER_RE = /<!--\s*command:\s*([a-z0-9_-]+)\s*-->/gi;
const DESIGN_MARKER_NAME = 'codespec-design-change';
const DESIGN_CMD_RE = /^\/?(?:codespec[:/-]design|opsx[:/-]design)$/i;
const DESIGN_SLASH_RE =
  /^\s*\/(?:codespec[:/-]design|opsx[:/-]design)(?:[ \t]*\r?\n([\s\S]*)|[ \t]+([\s\S]*)|[ \t]*$)/i;

export interface SessionStartHookInput {
  transcript_path?: string;
  source?: string;
}

export interface SessionStartHookOutput {
  hookSpecificOutput: {
    hookEventName: 'SessionStart';
    additionalContext: string;
  };
}

interface TranscriptEntry {
  type?: string;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  message?: { content?: unknown };
}

function getEntryText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b): b is { type: string; text: string } =>
      Boolean(b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string'),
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

function extractDesignSlashInput(text: string): { matched: boolean; input: string | null } {
  const cmdTag = (extractXmlTag(text, 'command-name') ?? extractXmlTag(text, 'command-message') ?? '').trim();
  if (cmdTag) {
    if (!DESIGN_CMD_RE.test(cmdTag)) return { matched: false, input: null };
    const args = extractXmlTag(text, 'command-args')?.trim() || null;
    return { matched: true, input: args };
  }

  const m = text.match(DESIGN_SLASH_RE);
  if (!m) return { matched: false, input: null };
  const args = (m[1] ?? m[2] ?? '').trim();
  return { matched: true, input: args || null };
}

export function extractDesignSessionFromTranscript(jsonlContent: string): {
  isDesignSession: boolean;
  rawInput: string | null;
} {
  let activeDesign = false;
  let currentRawInput: string | null = null;
  let hasPendingInput = false;
  let pendingInput: string | null = null;

  for (const line of jsonlContent.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let entry: TranscriptEntry;
    try {
      entry = JSON.parse(trimmed) as TranscriptEntry;
    } catch {
      continue;
    }

    if (entry.type !== 'user' || entry.isCompactSummary) continue;

    const text = getEntryText(entry.message?.content);
    if (!text) continue;

    const marker = extractLastCommandMarker(text);
    if (marker === DESIGN_MARKER_NAME) {
      if (hasPendingInput) {
        currentRawInput = pendingInput;
      } else if (!activeDesign) {
        currentRawInput = null;
      }
      activeDesign = true;
      hasPendingInput = false;
      pendingInput = null;
      continue;
    }

    if (marker !== null) {
      activeDesign = false;
      currentRawInput = null;
      hasPendingInput = false;
      pendingInput = null;
      continue;
    }

    if (!entry.isMeta) {
      const slash = extractDesignSlashInput(text);
      if (slash.matched) {
        hasPendingInput = true;
        pendingInput = slash.input;
      }
    }
  }

  return {
    isDesignSession: activeDesign,
    rawInput: activeDesign ? currentRawInput : null,
  };
}

export function buildCompactRestoreContext(rawInput: string | null): string {
  const prompt = `[CodeSpec-design 工作流上下文压缩恢复 — 强制前置动作]
当前会话正在执行 \`${DESIGN_SKILL_NAME}\` 设计工作流，刚刚发生了上下文压缩，之前加载的 \`${DESIGN_SKILL_NAME}\` Skill 内容可能已被截断或丢失。

在你执行任何其他工具或回复之前，**必须立即按以下要求执行**：
1. 立即调用 \`Skill\` 工具重新加载 \`${DESIGN_SKILL_NAME}\`；只需重新加载 \`${DESIGN_SKILL_NAME}\`，其他 Skill 无需重新加载。
2. 重新加载完成后，**严禁从步骤 1 重新开始**（不要重跑已完成步骤，不要覆盖已完成交付件），请结合上方压缩摘要与当前进度，直接从中断处继续执行剩余步骤直至全部完成。`;

  const trimmed = rawInput?.trim();
  return trimmed ? `${prompt}\n\n用户的原始输入：\n${trimmed}` : prompt;
}

export function handleDesignCompactRestore(
  hookInput: SessionStartHookInput,
): SessionStartHookOutput | null {
  if (hookInput.source && hookInput.source !== 'compact') return null;
  if (!hookInput.transcript_path) return null;

  let jsonl: string;
  try {
    jsonl = fs.readFileSync(hookInput.transcript_path, 'utf8');
  } catch {
    return null;
  }

  const { isDesignSession, rawInput } = extractDesignSessionFromTranscript(jsonl);
  if (!isDesignSession) return null;

  return {
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: buildCompactRestoreContext(rawInput),
    },
  };
}

export async function runDesignCompactRestoreFromStdin(
  stdin: NodeJS.ReadableStream = process.stdin,
  stdout: NodeJS.WritableStream = process.stdout,
): Promise<boolean> {
  const chunks: Buffer[] = [];
  for await (const chunk of stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return false;

  let parsed: SessionStartHookInput;
  try {
    parsed = JSON.parse(raw) as SessionStartHookInput;
  } catch {
    return false;
  }

  const result = handleDesignCompactRestore(parsed);
  if (!result) return false;

  stdout.write(JSON.stringify(result) + '\n');
  return true;
}
