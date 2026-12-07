/**
 * Idempotent registration and cleanup of the CodeSpec `SessionStart (compact)`
 * hook inside CodeAgent's user-level settings (`~/.cac/settings.json`).
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const DESIGN_COMPACT_RESTORE_COMMAND = 'codespec hook design-compact-restore';
export const DESIGN_COMPACT_RESTORE_MATCHER = 'compact';

export type HookRegistrationStatus = 'added' | 'exists' | 'skipped-invalid';

interface HookMatcherEntry {
  matcher?: unknown;
  hooks?: unknown;
  [key: string]: unknown;
}

export function getCodeAgentSettingsPath(): string {
  const configDir = process.env.CODEAGENT3_CONFIG_DIR || path.join(os.homedir(), '.cac');
  return path.join(configDir, 'settings.json');
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isDesignCompactRestoreHook(entry: unknown): boolean {
  return (
    isPlainObject(entry) &&
    entry.type === 'command' &&
    typeof entry.command === 'string' &&
    entry.command.trim() === DESIGN_COMPACT_RESTORE_COMMAND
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

export async function ensureDesignCompactRestoreHook(
  settingsPath: string = getCodeAgentSettingsPath(),
): Promise<HookRegistrationStatus> {
  const config = await readSettings(settingsPath);
  if (!config) return 'skipped-invalid';

  if (config.hooks !== undefined && !isPlainObject(config.hooks)) return 'skipped-invalid';
  const hooks: Record<string, unknown> = isPlainObject(config.hooks) ? config.hooks : {};
  if (hooks.SessionStart !== undefined && !Array.isArray(hooks.SessionStart)) {
    return 'skipped-invalid';
  }

  const list: unknown[] = Array.isArray(hooks.SessionStart) ? [...hooks.SessionStart] : [];
  let compactIdx = -1;

  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    if (!isPlainObject(entry) || entry.matcher !== DESIGN_COMPACT_RESTORE_MATCHER) continue;
    if (compactIdx === -1) compactIdx = i;
    if (Array.isArray(entry.hooks) && entry.hooks.some(isDesignCompactRestoreHook)) {
      return 'exists';
    }
  }

  const hookEntry = { type: 'command', command: DESIGN_COMPACT_RESTORE_COMMAND };
  if (compactIdx >= 0) {
    const existing = list[compactIdx] as HookMatcherEntry;
    list[compactIdx] = {
      ...existing,
      hooks: [...(Array.isArray(existing.hooks) ? existing.hooks : []), hookEntry],
    };
  } else {
    list.push({ matcher: DESIGN_COMPACT_RESTORE_MATCHER, hooks: [hookEntry] });
  }

  const updated = { ...config, hooks: { ...hooks, SessionStart: list } };
  await fs.promises.mkdir(path.dirname(settingsPath), { recursive: true });
  await fs.promises.writeFile(settingsPath, JSON.stringify(updated, null, 2) + '\n', 'utf-8');
  return 'added';
}

export async function removeDesignCompactRestoreHook(
  settingsPath: string = getCodeAgentSettingsPath(),
): Promise<boolean> {
  if (!fs.existsSync(settingsPath)) return false;
  const config = await readSettings(settingsPath);
  if (!config || !isPlainObject(config.hooks) || !Array.isArray(config.hooks.SessionStart)) {
    return false;
  }

  let removed = false;
  const nextList: unknown[] = [];
  for (const entry of config.hooks.SessionStart) {
    if (!isPlainObject(entry) || !Array.isArray(entry.hooks)) {
      nextList.push(entry);
      continue;
    }
    const filtered = entry.hooks.filter((h) => !isDesignCompactRestoreHook(h));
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
    nextHooks.SessionStart = nextList;
  } else {
    delete nextHooks.SessionStart;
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
