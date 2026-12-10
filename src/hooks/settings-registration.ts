/**
 * Idempotent registration and cleanup of CodeSpec lifecycle hooks
 * inside CodeAgent's user-level settings (`~/.cac/settings.json`).
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const DESIGN_COMPACT_RESTORE_COMMAND = 'codespec hook design-compact-restore';
export const DESIGN_COMPACT_RESTORE_MATCHER = 'compact';

export const ASK_USER_TIMEOUT_COMMAND = 'codespec hook ask-user-timeout';
export const ASK_USER_TIMEOUT_MATCHER = 'AskUserQuestion';
export const ASK_USER_TIMEOUT_HOOK_TIMEOUT_SECONDS = 600;

export type HookRegistrationStatus = 'added' | 'exists' | 'skipped-invalid';

interface HookMatcherEntry {
  matcher?: unknown;
  hooks?: unknown;
  [key: string]: unknown;
}

interface CommandHookSpec {
  eventName: string;
  matcher: string;
  command: string;
  timeout?: number;
}

export function getCodeAgentSettingsPath(): string {
  const configDir = process.env.CODEAGENT3_CONFIG_DIR || path.join(os.homedir(), '.cac');
  return path.join(configDir, 'settings.json');
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isCommandHook(entry: unknown, command: string): boolean {
  return (
    isPlainObject(entry) &&
    entry.type === 'command' &&
    typeof entry.command === 'string' &&
    entry.command.trim() === command
  );
}

async function readSettings(settingsPath: string): Promise<Record<string, unknown> | null> {
  if (!fs.existsSync(settingsPath)) return {};
  try {
    const raw = (await fs.promises.readFile(settingsPath, 'utf-8')).trim();
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function ensureCommandHook(
  spec: CommandHookSpec,
  settingsPath: string,
): Promise<HookRegistrationStatus> {
  const config = await readSettings(settingsPath);
  if (!config) return 'skipped-invalid';

  if (config.hooks !== undefined && !isPlainObject(config.hooks)) return 'skipped-invalid';
  const hooks: Record<string, unknown> = isPlainObject(config.hooks) ? config.hooks : {};
  const existingEventHooks = hooks[spec.eventName];
  if (existingEventHooks !== undefined && !Array.isArray(existingEventHooks)) {
    return 'skipped-invalid';
  }

  const list: unknown[] = Array.isArray(existingEventHooks) ? [...existingEventHooks] : [];
  let matcherIdx = -1;

  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    if (!isPlainObject(entry) || entry.matcher !== spec.matcher) continue;
    if (matcherIdx === -1) matcherIdx = i;
    if (Array.isArray(entry.hooks) && entry.hooks.some((h) => isCommandHook(h, spec.command))) {
      return 'exists';
    }
  }

  const hookEntry: Record<string, unknown> = {
    type: 'command',
    command: spec.command,
    ...(spec.timeout !== undefined ? { timeout: spec.timeout } : {}),
  };
  if (matcherIdx >= 0) {
    const existing = list[matcherIdx] as HookMatcherEntry;
    list[matcherIdx] = {
      ...existing,
      hooks: [...(Array.isArray(existing.hooks) ? existing.hooks : []), hookEntry],
    };
  } else {
    list.push({ matcher: spec.matcher, hooks: [hookEntry] });
  }

  const updated = { ...config, hooks: { ...hooks, [spec.eventName]: list } };
  await fs.promises.mkdir(path.dirname(settingsPath), { recursive: true });
  await fs.promises.writeFile(settingsPath, JSON.stringify(updated, null, 2) + '\n', 'utf-8');
  return 'added';
}

async function removeCommandHook(
  eventName: string,
  command: string,
  settingsPath: string,
): Promise<boolean> {
  if (!fs.existsSync(settingsPath)) return false;
  const config = await readSettings(settingsPath);
  if (!config || !isPlainObject(config.hooks) || !Array.isArray(config.hooks[eventName])) {
    return false;
  }

  let removed = false;
  const nextList: unknown[] = [];
  for (const entry of config.hooks[eventName] as unknown[]) {
    if (!isPlainObject(entry) || !Array.isArray(entry.hooks)) {
      nextList.push(entry);
      continue;
    }
    const filtered = entry.hooks.filter((h) => !isCommandHook(h, command));
    if (filtered.length < entry.hooks.length) {
      removed = true;
      if (filtered.length > 0) {
        nextList.push({ ...entry, hooks: filtered });
      }
    } else {
      nextList.push(entry);
    }
  }

  if (!removed) return false;

  const nextHooks: Record<string, unknown> = { ...config.hooks };
  if (nextList.length > 0) {
    nextHooks[eventName] = nextList;
  } else {
    delete nextHooks[eventName];
  }

  const nextConfig: Record<string, unknown> = { ...config };
  if (Object.keys(nextHooks).length > 0) {
    nextConfig.hooks = nextHooks;
  } else {
    delete nextConfig.hooks;
  }

  await fs.promises.writeFile(settingsPath, JSON.stringify(nextConfig, null, 2) + '\n', 'utf-8');
  return true;
}

export async function ensureDesignCompactRestoreHook(
  settingsPath: string = getCodeAgentSettingsPath(),
): Promise<HookRegistrationStatus> {
  return ensureCommandHook(
    {
      eventName: 'SessionStart',
      matcher: DESIGN_COMPACT_RESTORE_MATCHER,
      command: DESIGN_COMPACT_RESTORE_COMMAND,
    },
    settingsPath,
  );
}

export async function removeDesignCompactRestoreHook(
  settingsPath: string = getCodeAgentSettingsPath(),
): Promise<boolean> {
  return removeCommandHook('SessionStart', DESIGN_COMPACT_RESTORE_COMMAND, settingsPath);
}

export async function ensureAskUserTimeoutHook(
  settingsPath: string = getCodeAgentSettingsPath(),
): Promise<HookRegistrationStatus> {
  return ensureCommandHook(
    {
      eventName: 'PermissionRequest',
      matcher: ASK_USER_TIMEOUT_MATCHER,
      command: ASK_USER_TIMEOUT_COMMAND,
      timeout: ASK_USER_TIMEOUT_HOOK_TIMEOUT_SECONDS,
    },
    settingsPath,
  );
}

export async function removeAskUserTimeoutHook(
  settingsPath: string = getCodeAgentSettingsPath(),
): Promise<boolean> {
  return removeCommandHook('PermissionRequest', ASK_USER_TIMEOUT_COMMAND, settingsPath);
}
