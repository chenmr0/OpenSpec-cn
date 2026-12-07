import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cliProjectRoot, runCLI } from '../helpers/run-cli.js';

describe('codespec check-plantuml', () => {
  const withoutExternalTools = { PATH: '', JAVA_HOME: '', PLANTUML_JAR: '' };
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'codespec-plantuml-test-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('allows documents without diagrams and ignores literal examples in longer fences', async () => {
    const file = path.join(dir, '说明.md');
    await writeFile(file, ['````markdown', '```plantuml', '示例', '```', '````'].join('\n'));
    const result = await runCLI(['check-plantuml', file]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('0 张图');
  });

  it('ignores inline backtick spans and accepts backticks in tilde fence info', async () => {
    const file = path.join(dir, '行内代码.md');
    await writeFile(file, [
      '```plantuml``` 代码块用于画图', '```foo``` is inline',
      '~~~plantuml `示例`', '@startuml', 'participant [无效]', '@enduml', '~~~',
      '```plantuml ```',
    ].join('\n'));
    const result = await runCLI(['check-plantuml', file]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.trim().split(/\r?\n/)).toHaveLength(1);
    expect(result.stderr).toContain(`${file}:5: Syntax Error`);
  });

  it('distinguishes indented code from fences relative to a list item', async () => {
    const file = path.join(dir, '缩进.md');
    await writeFile(file, [
      '    ```plantuml', '    example only', '    ```', '',
      '\t~~~puml', '\texample only', '\t~~~', '',
      '- 外层', '  - 内层', '',
      '    ```plantuml', '    @startuml', '    A -> B', '    @enduml', '    ```', '',
      '123. ~~~puml', '     @startuml', '     A -> B', '     @enduml', '     ~~~',
    ].join('\n'));
    const result = await runCLI(['check-plantuml', file]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain('2 张图');
  });

  it('continues after unreadable paths and an engine exception in an earlier diagram', async () => {
    const missing = path.join(dir, '缺失.md');
    const file = path.join(dir, '引擎异常.md');
    const next = path.join(dir, '下一份.md');
    const invalid = ['```puml', '@startuml', 'participant [无效]', '@enduml', '```'];
    await writeFile(file, ['```puml', '@startfoo', 'ignored', '@endfoo', '```', '', ...invalid].join('\n'));
    await writeFile(next, invalid.join('\n'));
    const result = await runCLI(['check-plantuml', missing, dir, file, next]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`${missing}: 无法读取 Markdown 文件`);
    expect(result.stderr).toContain(`${dir}: 无法读取 Markdown 文件`);
    expect(result.stderr).toContain(`${file}:2: PlantUML 校验失败`);
    expect(result.stderr).toContain(`${file}:9: Syntax Error`);
    expect(result.stderr).toContain(`${next}:3: Syntax Error`);
    expect(result.stdout).toBe('');
  });

  it('keeps previous diagram types and preprocessor definitions out of later diagnostics', async () => {
    const file = path.join(dir, '批量图.md');
    const lines = [
      '```plantuml', '@startuml', '!$localVar = "set"', '!define ONLY_FIRST local',
      '!procedure $localProc()', 'A -> B: local', '!endprocedure',
      '!pragma teoz true', '!theme plain', 'skinparam monochrome true', '[*] --> Ready', '@enduml', '```',
      '```plantuml', '@startuml', '!theme plain', 'A -> B: hi', 'participant [无效]', '@enduml', '```',
      '```plantuml', '@startuml', '!ifdef ONLY_FIRST', '!error leaked definition', '!endif',
      '!if %variable_exists("$localVar")', '!error leaked variable', '!endif',
      '!if %function_exists("$localProc")', '!error leaked procedure', '!endif',
      'participant A', 'A -> B', '@enduml', '```',
    ];
    await writeFile(file, lines.join('\n'));
    const result = await runCLI(['check-plantuml', file]);
    const errorLine = lines.indexOf('participant [无效]') + 1;
    expect(result.exitCode).toBe(1);
    expect(result.stderr.trim()).toBe(`${file}:${errorLine}: Syntax Error? (Assumed diagram type: sequence)`);
  });

  it('continues in a fresh VM after a diagram times out', async () => {
    const file = path.join(dir, '超时.md');
    await writeFile(file, [
      '```puml', '@startuml', "' bounded timeout probe", 'A -> B', '@enduml', '```',
      '```puml', '@startuml', 'participant [无效]', '@enduml', '```',
    ].join('\n'));
    const preload = path.join(cliProjectRoot, 'test/fixtures/plantuml-bounded-timeout.cjs').replaceAll('\\', '/');
    const result = await runCLI(['check-plantuml', file], {
      env: { ...withoutExternalTools, NODE_OPTIONS: `--require "${preload}"` },
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`${file}:2: PlantUML 校验失败。 Script execution timed out`);
    expect(result.stderr).toContain(`${file}:9: Syntax Error`);
  });

  it('fails once when the bundled engine cannot load', async () => {
    const checker = path.join(dir, 'detached-checker.mjs');
    await copyFile(path.join(cliProjectRoot, 'bin/check-plantuml.mjs'), checker);
    const design = path.join(cliProjectRoot, 'src/core/templates/reference/delta-design.md');
    const result = spawnSync(process.execPath, [checker, design, design], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr.trim().split(/\r?\n/)).toHaveLength(1);
    expect(result.stderr).toContain('无法加载内置 PlantUML 引擎');
  });

  it('reports missing diagram and Markdown endings', async () => {
    const file = path.join(dir, '未闭合.md');
    await writeFile(file, ['~~~puml', '@startuml', 'A -> B', '~~~', '', '```plantuml', '@startuml'].join('\r\n'));
    const result = await runCLI(['check-plantuml', file]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`${file}:2: 缺少 @enduml`);
    expect(result.stderr).toContain(`${file}:6: PlantUML 的 Markdown 代码块未闭合`);
  });

  it('validates every shipped example using only the bundled parser and themes', async () => {
    const templates = [
      'src/core/templates/reference/delta-design.md',
      'src/core/templates/reference/analysis.md',
      'schemas/spec-driven/templates/design.md',
    ];
    const valid = await runCLI(['check-plantuml', ...templates], { cwd: cliProjectRoot, env: withoutExternalTools });
    expect(valid.exitCode, valid.stderr).toBe(0);
    expect(valid.stdout).toContain('5 张图');
    expect(valid.stderr).toBe('');
  });

  it('reports the original Markdown line after expanding a theme in the second diagram', async () => {
    const file = path.join(dir, '设计 草稿.md');
    await writeFile(file, [
      '# 设计', '```plantuml', '@startuml', 'A -> B', '@enduml', '```', '',
      '~~~puml', '', '@startuml', '!theme plain', 'A -> B: 请求', 'participant [无效]', '@enduml', '~~~',
    ].join('\r\n'));
    const invalid = await runCLI(['check-plantuml', file], { env: withoutExternalTools });
    expect(invalid.exitCode).toBe(1);
    expect(invalid.stderr).toContain(`${file}:13:`);
    expect(invalid.stderr).toContain('Syntax Error');
  });

  it('reports unknown themes and unavailable includes in the same offline pass', async () => {
    const file = path.join(dir, '资源错误.md');
    await writeFile(file, [
      '```plantuml', '@startuml', '!theme codespec-missing-theme', 'A -> B', '@enduml', '```',
      '```plantuml', '@startuml', '!includeurl https://example.invalid/diagram.puml', 'A -> B', '@enduml', '```',
    ].join('\n'));
    const result = await runCLI(['check-plantuml', file], { env: withoutExternalTools });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`${file}:3: Cannot load theme`);
    expect(result.stderr).toContain(`${file}:9: cannot include`);
  });
});
