import { existsSync, readFileSync, statSync } from 'fs';
import path from 'path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

const KeepRecentTasksSchema = z
  .number()
  .int()
  .min(0)
  .describe('Number of recently completed tasks to keep uncompressed');

const CompressionCommandConfigSchema = z.object({
  keepRecentTasks: KeepRecentTasksSchema.optional(),
});

const CompressionConfigSchema = z.object({
  // Legacy: existing projects may still use compression.keepRecentTasks.
  keepRecentTasks: KeepRecentTasksSchema.optional(),
  apply: CompressionCommandConfigSchema.optional(),
  'apply-quick': CompressionCommandConfigSchema.optional(),
});

/**
 * Valid reviewer identifiers that may be skipped via config.
 * Keep in sync with the reviewer agents installed by skill-generation.ts.
 */
export const VALID_REVIEWERS = new Set([
  'spec-reviewer',
  'code-quality-reviewer',
  'change-verifier',
]);

const ApplyConfigSchema = z.object({
  // Reviewers listed here are skipped during the apply phase in speed-first
  // (main) mode. Unknown values are filtered out with a warning during parsing.
  skipReviewers: z
    .array(z.string())
    .optional()
    .describe('Reviewers to skip during apply (spec-reviewer, code-quality-reviewer, change-verifier)'),
});

// Per-test-mode flow config: raw graphviz dot + example workflow text. Consumed
// by `codespec apply-subagent flow` and passed through verbatim — no
// validation, no step-list generation. Omit either field to fall back to the
// built-in default shipped with the command.
const TestModeConfigSchema = z.object({
  flowDot: z
    .string()
    .optional()
    .describe('Per-task flow as raw dot (consumed by codespec apply-subagent flow)'),
  example: z
    .string()
    .optional()
    .describe('Example workflow text shown to the agent (consumed by codespec apply-subagent flow)'),
});

export type TestModeConfig = z.infer<typeof TestModeConfigSchema>;

/**
 * Valid test-strategy values for the Plan-phase `plan.testStrategy` config.
 * Mirrors `TestMode` in apply-subagent-flow.ts (tdd / test-after / no-test).
 */
export const VALID_TEST_STRATEGIES = new Set(['tdd', 'test-after', 'no-test']);

/**
 * Valid execution-mode values for the Plan-phase `plan.executionMode` config.
 * Mirrors the `执行模式` marker written to task.md headers (subagent / main).
 */
export const VALID_EXECUTION_MODES = new Set(['subagent', 'main']);

const PlanConfigSchema = z.object({
  // Plan-phase strategy defaults. When configured, the propose workflow
  // adopts the value directly via `codespec plan defaults --json` and skips the
  // corresponding AskUserQuestion. Each field is independently optional.
  testStrategy: z
    .enum(['tdd', 'test-after', 'no-test'])
    .optional()
    .describe('Plan 阶段测试策略默认值（tdd / test-after / no-test，已配置时跳过询问）'),
  executionMode: z
    .enum(['subagent', 'main'])
    .optional()
    .describe('Plan 阶段执行模式默认值（subagent 质量优先 / main 速度优先，已配置时跳过询问）'),
}).describe('Plan 阶段策略默认值（已配置时跳过对应询问）');

export type PlanConfig = z.infer<typeof PlanConfigSchema>;

const AskUserTimeoutConfigSchema = z.object({
  enabled: z
    .boolean()
    .optional()
    .describe('是否开启 AskUserQuestion 超时自动继续（默认 false）'),
  timeoutSeconds: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('AskUserQuestion 超时时间（秒，默认 180）'),
}).describe('AskUserQuestion 超时自动继续设置（默认关闭）');

export type AskUserTimeoutConfig = z.infer<typeof AskUserTimeoutConfigSchema>;

const SubagentApplyConfigSchema = z.object({
  // Per-test-mode per-task flow for subagent mode, keyed by the `测试策略`
  // marker in task.md headers (tdd / test-after / no-test). Each mode is
  // optional and independently customized.
  tdd: TestModeConfigSchema.optional(),
  'test-after': TestModeConfigSchema.optional(),
  'no-test': TestModeConfigSchema.optional(),
}).describe('Subagent-mode apply settings per test mode (consumed by codespec apply-subagent flow)');

/**
 * Zod schema for project configuration.
 *
 * Purpose:
 * 1. Documentation - clearly defines the config file structure
 * 2. Type safety - TypeScript infers ProjectConfig type from schema
 * 3. Runtime validation - uses safeParse() for resilient field-by-field validation
 *
 * Why Zod over manual validation:
 * - Helps understand CodeSpec's data interfaces at a glance
 * - Single source of truth for type and validation
 * - Consistent with other CodeSpec schemas
 */
export const ProjectConfigSchema = z.object({
  // Required: which schema to use (e.g., "spec-driven", or project-local schema name)
  schema: z
    .string()
    .min(1)
    .describe('The workflow schema to use (e.g., "spec-driven")'),

  // Optional: project context (injected into all artifact instructions)
  // Max size: 50KB (enforced during parsing)
  context: z
    .string()
    .optional()
    .describe('Project context injected into all artifact instructions'),

  // Optional: per-artifact rules (additive to schema's built-in guidance)
  rules: z
    .record(
      z.string(), // artifact ID
      z.array(z.string()) // list of rules
    )
    .optional()
    .describe('Per-artifact rules, keyed by artifact ID'),

  // Optional: compression settings for completed task context
  compression: CompressionConfigSchema
    .optional()
    .describe('Compression settings for completed task context'),

  // Optional: apply phase settings (e.g. which reviewers to skipped for speed)
  apply: ApplyConfigSchema
    .optional()
    .describe('Apply phase settings (e.g. reviewers to skip)'),

  // Optional: subagent-mode apply settings (per-task flow as raw dot).
  // Independent top-level section, deliberately separate from `apply` (main mode).
  'subagent-apply': SubagentApplyConfigSchema
    .optional()
    .describe('Subagent-mode apply settings (per-task flow as raw dot)'),

  // Optional: Plan-phase strategy defaults (test strategy / execution mode).
  // When configured, `codespec plan defaults --json` returns the values and the
  // propose workflow skips the corresponding AskUserQuestion.
  plan: PlanConfigSchema
    .optional()
    .describe('Plan 阶段策略默认值（测试策略 / 执行模式，已配置时跳过对应询问）'),

  // Optional: AskUserQuestion timeout auto-continue hook settings (disabled by default).
  askUserTimeout: AskUserTimeoutConfigSchema
    .optional()
    .describe('AskUserQuestion 超时自动继续设置（默认关闭，enabled: true 时生效）'),
});

export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;

const MAX_CONTEXT_SIZE = 50 * 1024; // 50KB hard limit

/**
 * Read and parse codespec/config.yaml from project root.
 * Uses resilient parsing - validates each field independently using Zod safeParse.
 * Returns null if file doesn't exist.
 * Returns partial config if some fields are invalid (with warnings).
 *
 * Performance note (Jan 2025):
 * Benchmarks showed direct file reads are fast enough without caching:
 * - Typical config (1KB): ~0.5ms per read
 * - Large config (50KB): ~1.6ms per read
 * - Missing config: ~0.01ms per read
 * Config is read 1-2 times per command (schema resolution + instruction loading),
 * adding ~1-3ms total overhead. Caching would add complexity (mtime checks,
 * invalidation logic) for negligible benefit. Direct reads also ensure config
 * changes are reflected immediately without stale cache issues.
 *
 * @param projectRoot - The root directory of the project (where `codespec/` lives)
 * @returns Parsed config or null if file doesn't exist
 */
export function readProjectConfig(projectRoot: string): ProjectConfig | null {
  // Try both .yaml and .yml, prefer .yaml
  let configPath = path.join(projectRoot, 'codespec', 'config.yaml');
  if (!existsSync(configPath)) {
    configPath = path.join(projectRoot, 'codespec', 'config.yml');
    if (!existsSync(configPath)) {
      return null; // No config is OK
    }
  }

  try {
    const content = readFileSync(configPath, 'utf-8');
    const raw = parseYaml(content);

    if (!raw || typeof raw !== 'object') {
      console.warn(`codespec/config.yaml is not a valid YAML object`);
      return null;
    }

    const config: Partial<ProjectConfig> = {};

    // Parse schema field using Zod
    const schemaField = z.string().min(1);
    const schemaResult = schemaField.safeParse(raw.schema);
    if (schemaResult.success) {
      config.schema = schemaResult.data;
    } else if (raw.schema !== undefined) {
      console.warn(`Invalid 'schema' field in config (must be non-empty string)`);
    }

    // Parse context field with size limit
    if (raw.context !== undefined) {
      const contextField = z.string();
      const contextResult = contextField.safeParse(raw.context);

      if (contextResult.success) {
        const contextSize = Buffer.byteLength(contextResult.data, 'utf-8');
        if (contextSize > MAX_CONTEXT_SIZE) {
          console.warn(
            `Context too large (${(contextSize / 1024).toFixed(1)}KB, limit: ${MAX_CONTEXT_SIZE / 1024}KB)`
          );
          console.warn(`Ignoring context field`);
        } else {
          config.context = contextResult.data;
        }
      } else {
        console.warn(`Invalid 'context' field in config (must be string)`);
      }
    }

    // Parse rules field using Zod
    if (raw.rules !== undefined) {
      const rulesField = z.record(z.string(), z.array(z.string()));

      // First check if it's an object structure (guard against null since typeof null === 'object')
      if (typeof raw.rules === 'object' && raw.rules !== null && !Array.isArray(raw.rules)) {
        const parsedRules: Record<string, string[]> = {};
        let hasValidRules = false;

        for (const [artifactId, rules] of Object.entries(raw.rules)) {
          const rulesArrayResult = z.array(z.string()).safeParse(rules);

          if (rulesArrayResult.success) {
            // Filter out empty strings
            const validRules = rulesArrayResult.data.filter((r) => r.length > 0);
            if (validRules.length > 0) {
              parsedRules[artifactId] = validRules;
              hasValidRules = true;
            }
            if (validRules.length < rulesArrayResult.data.length) {
              console.warn(
                `Some rules for '${artifactId}' are empty strings, ignoring them`
              );
            }
          } else {
            console.warn(
              `Rules for '${artifactId}' must be an array of strings, ignoring this artifact's rules`
            );
          }
        }

        if (hasValidRules) {
          config.rules = parsedRules;
        }
      } else {
        console.warn(`Invalid 'rules' field in config (must be object)`);
      }
    }

    // Parse compression field using Zod
    if (raw.compression !== undefined) {
      const compressionResult = CompressionConfigSchema.safeParse(raw.compression);
      if (compressionResult.success) {
        config.compression = compressionResult.data;
      } else {
        console.warn(`Invalid 'compression' field in config`);
      }
    }

    // Parse apply field, validating skipReviewers entries against known reviewers
    if (raw.apply !== undefined) {
      if (typeof raw.apply === 'object' && raw.apply !== null && !Array.isArray(raw.apply)) {
        const applyRaw = raw.apply as Record<string, unknown>;
        if (applyRaw.skipReviewers !== undefined) {
          const skipResult = z.array(z.string()).safeParse(applyRaw.skipReviewers);
          if (skipResult.success) {
            const valid: string[] = [];
            for (const reviewer of skipResult.data) {
              if (VALID_REVIEWERS.has(reviewer)) {
                if (!valid.includes(reviewer)) {
                  valid.push(reviewer);
                }
              } else {
                const known = Array.from(VALID_REVIEWERS).join(', ');
                console.warn(
                  `Unknown reviewer '${reviewer}' in apply.skipReviewers, ignoring. Valid reviewers: ${known}`
                );
              }
            }
            if (valid.length > 0) {
              config.apply = { skipReviewers: valid };
            }
          } else {
            console.warn(`Invalid 'apply.skipReviewers' field in config (must be array of strings)`);
          }
        }
      } else {
        console.warn(`Invalid 'apply' field in config (must be object)`);
      }
    }

    // Parse subagent-apply field (per-test-mode flow as raw dot + example),
    // independent of `apply`. Keys are tdd / test-after / no-test.
    if (raw['subagent-apply'] !== undefined) {
      const subagentRaw = raw['subagent-apply'];
      if (
        typeof subagentRaw === 'object' &&
        subagentRaw !== null &&
        !Array.isArray(subagentRaw)
      ) {
        const subagentObj = subagentRaw as Record<string, unknown>;
        const modes: Record<string, TestModeConfig> = {};
        for (const modeKey of ['tdd', 'test-after', 'no-test'] as const) {
          const modeRaw = subagentObj[modeKey];
          if (modeRaw === undefined) continue;

          if (
            typeof modeRaw !== 'object' ||
            modeRaw === null ||
            Array.isArray(modeRaw)
          ) {
            console.warn(
              `Invalid 'subagent-apply.${modeKey}' field in config (must be object)`
            );
            continue;
          }
          const modeObj = modeRaw as Record<string, unknown>;
          const parsed: TestModeConfig = {};
          let hasField = false;

          if (modeObj.flowDot !== undefined) {
            const flowDotResult = z.string().safeParse(modeObj.flowDot);
            if (flowDotResult.success) {
              parsed.flowDot = flowDotResult.data;
              hasField = true;
            } else {
              console.warn(
                `Invalid 'subagent-apply.${modeKey}.flowDot' field in config (must be string)`
              );
            }
          }
          if (modeObj.example !== undefined) {
            const exampleResult = z.string().safeParse(modeObj.example);
            if (exampleResult.success) {
              parsed.example = exampleResult.data;
              hasField = true;
            } else {
              console.warn(
                `Invalid 'subagent-apply.${modeKey}.example' field in config (must be string)`
              );
            }
          }

          if (hasField) {
            modes[modeKey] = parsed;
          }
        }
        if (Object.keys(modes).length > 0) {
          config['subagent-apply'] = modes;
        }
        // Legacy `taskFlow` key is no longer supported; warn if present.
        if (subagentObj.taskFlow !== undefined) {
          console.warn(
            `'subagent-apply.taskFlow' 已废弃，请改用 subagent-apply.tdd / test-after / no-test 三模式结构`
          );
        }
      } else {
        console.warn(`Invalid 'subagent-apply' field in config (must be object)`);
      }
    }

    // Parse plan field (Plan-phase strategy defaults: testStrategy / executionMode).
    // Each field is validated against its enum; unknown values are warned and
    // dropped. The section is only set when at least one field is valid.
    if (raw.plan !== undefined) {
      const planRaw = raw.plan;
      if (typeof planRaw === 'object' && planRaw !== null && !Array.isArray(planRaw)) {
        const planObj = planRaw as Record<string, unknown>;
        const parsed: PlanConfig = {};
        let hasField = false;

        if (planObj.testStrategy !== undefined) {
          if (typeof planObj.testStrategy === 'string' && VALID_TEST_STRATEGIES.has(planObj.testStrategy)) {
            parsed.testStrategy = planObj.testStrategy as PlanConfig['testStrategy'];
            hasField = true;
          } else {
            const known = Array.from(VALID_TEST_STRATEGIES).join(', ');
            console.warn(
              `Invalid 'plan.testStrategy' value in config (must be one of: ${known}), ignoring`
            );
          }
        }
        if (planObj.executionMode !== undefined) {
          if (typeof planObj.executionMode === 'string' && VALID_EXECUTION_MODES.has(planObj.executionMode)) {
            parsed.executionMode = planObj.executionMode as PlanConfig['executionMode'];
            hasField = true;
          } else {
            const known = Array.from(VALID_EXECUTION_MODES).join(', ');
            console.warn(
              `Invalid 'plan.executionMode' value in config (must be one of: ${known}), ignoring`
            );
          }
        }

        if (hasField) {
          config.plan = parsed;
        }
      } else {
        console.warn(`Invalid 'plan' field in config (must be object)`);
      }
    }

    // Parse askUserTimeout field (enabled switch + optional timeoutSeconds).
    if (raw.askUserTimeout !== undefined) {
      const timeoutRaw = raw.askUserTimeout;
      if (typeof timeoutRaw === 'object' && timeoutRaw !== null && !Array.isArray(timeoutRaw)) {
        const timeoutObj = timeoutRaw as Record<string, unknown>;
        const parsed: AskUserTimeoutConfig = {};
        let hasField = false;

        if (timeoutObj.enabled !== undefined) {
          const enabledResult = z.boolean().safeParse(timeoutObj.enabled);
          if (enabledResult.success) {
            parsed.enabled = enabledResult.data;
            hasField = true;
          } else {
            console.warn(`Invalid 'askUserTimeout.enabled' field in config (must be boolean)`);
          }
        }

        if (timeoutObj.timeoutSeconds !== undefined) {
          const secondsResult = z.number().int().positive().safeParse(timeoutObj.timeoutSeconds);
          if (secondsResult.success) {
            parsed.timeoutSeconds = secondsResult.data;
            hasField = true;
          } else {
            console.warn(
              `Invalid 'askUserTimeout.timeoutSeconds' field in config (must be positive integer)`
            );
          }
        }

        if (hasField) {
          config.askUserTimeout = parsed;
        }
      } else {
        console.warn(`Invalid 'askUserTimeout' field in config (must be object)`);
      }
    }

    // Return partial config even if some fields failed
    return Object.keys(config).length > 0 ? (config as ProjectConfig) : null;
  } catch (error) {
    console.warn(`Failed to parse codespec/config.yaml:`, error);
    return null;
  }
}

/**
 * Validate artifact IDs in rules against a schema's artifacts.
 * Called during instruction loading (when schema is known).
 * Returns warnings for unknown artifact IDs.
 *
 * @param rules - The rules object from config
 * @param validArtifactIds - Set of valid artifact IDs from the schema
 * @param schemaName - Name of the schema for error messages
 * @returns Array of warning messages for unknown artifact IDs
 */
export function validateConfigRules(
  rules: Record<string, string[]>,
  validArtifactIds: Set<string>,
  schemaName: string
): string[] {
  const warnings: string[] = [];

  for (const artifactId of Object.keys(rules)) {
    if (!validArtifactIds.has(artifactId)) {
      const validIds = Array.from(validArtifactIds).sort().join(', ');
      warnings.push(
        `Unknown artifact ID in rules: "${artifactId}". ` +
          `Valid IDs for schema "${schemaName}": ${validIds}`
      );
    }
  }

  return warnings;
}

/**
 * Suggest valid schema names when user provides invalid schema.
 * Uses fuzzy matching to find similar names.
 *
 * @param invalidSchemaName - The invalid schema name from config
 * @param availableSchemas - List of available schemas with their type (built-in or project-local)
 * @returns Error message with suggestions and available schemas
 */
export function suggestSchemas(
  invalidSchemaName: string,
  availableSchemas: { name: string; isBuiltIn: boolean }[]
): string {
  // Simple fuzzy match: Levenshtein distance
  function levenshtein(a: string, b: string): number {
    const matrix: number[][] = [];
    for (let i = 0; i <= b.length; i++) {
      matrix[i] = [i];
    }
    for (let j = 0; j <= a.length; j++) {
      matrix[0][j] = j;
    }
    for (let i = 1; i <= b.length; i++) {
      for (let j = 1; j <= a.length; j++) {
        if (b.charAt(i - 1) === a.charAt(j - 1)) {
          matrix[i][j] = matrix[i - 1][j - 1];
        } else {
          matrix[i][j] = Math.min(
            matrix[i - 1][j - 1] + 1,
            matrix[i][j - 1] + 1,
            matrix[i - 1][j] + 1
          );
        }
      }
    }
    return matrix[b.length][a.length];
  }

  // Find closest matches (distance <= 3)
  const suggestions = availableSchemas
    .map((s) => ({ ...s, distance: levenshtein(invalidSchemaName, s.name) }))
    .filter((s) => s.distance <= 3)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 3);

  const builtIn = availableSchemas.filter((s) => s.isBuiltIn).map((s) => s.name);
  const projectLocal = availableSchemas.filter((s) => !s.isBuiltIn).map((s) => s.name);

  let message = `Schema '${invalidSchemaName}' not found in codespec/config.yaml\n\n`;

  if (suggestions.length > 0) {
    message += `Did you mean one of these?\n`;
    suggestions.forEach((s) => {
      const type = s.isBuiltIn ? 'built-in' : 'project-local';
      message += `  - ${s.name} (${type})\n`;
    });
    message += '\n';
  }

  message += `Available schemas:\n`;
  if (builtIn.length > 0) {
    message += `  Built-in: ${builtIn.join(', ')}\n`;
  }
  if (projectLocal.length > 0) {
    message += `  Project-local: ${projectLocal.join(', ')}\n`;
  } else {
    message += `  Project-local: (none found)\n`;
  }

  message += `\nFix: Edit codespec/config.yaml and change 'schema: ${invalidSchemaName}' to a valid schema name`;

  return message;
}
