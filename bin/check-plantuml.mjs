#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { createContext, Script } from 'node:vm';
import { gunzipSync } from 'node:zlib';

const usage = `用法：codespec check-plantuml <Markdown 文件> [...]
示例：codespec check-plantuml delta-design.md analysis.md
也可直接运行 node bin/check-plantuml.mjs <Markdown 文件> [...]
使用随 CodeSpec 提供的 PlantUML 引擎离线检查 plantuml 和 puml 代码块。
支持内置主题。引用外部文件或 URL 的图会收到加载错误。`;

const checkDiagram = new Script('PlantUML.checkSyntax(source)', { filename: 'plantuml-check.js' });
const timeout = 30_000;
let engine;
let parserContext;

function report(file, line, message) {
  const location = line === undefined ? file : `${file}:${line}`;
  console.error(`${location}: ${message}`);
  process.exitCode = 1;
}

function loadParserContext() {
  try {
    if (!engine) {
      const bundle = readFileSync(new URL('./vendor/plantuml/syntax.js.gz', import.meta.url));
      engine = new Script(gunzipSync(bundle).toString('utf8'), { filename: 'plantuml-syntax.js' });
    }
    const context = createContext({}, { codeGeneration: { strings: false, wasm: false } });
    engine.runInContext(context, { timeout });
    if (typeof context.PlantUML?.checkSyntax !== 'function') {
      throw new Error('缺少 checkSyntax 入口');
    }
    return context;
  } catch (error) {
    throw new Error(`无法加载内置 PlantUML 引擎。 ${error.message}`);
  }
}

function checkSyntax(file, lines, start, end) {
  const context = parserContext ??= loadParserContext();
  context.source = [lines[start].trim(), ...lines.slice(start + 1, end), lines[end].trim()].join('\n');
  try {
    const result = JSON.parse(checkDiagram.runInContext(context, { timeout }));
    if (!result.valid) {
      const message = result.errorMessage?.startsWith('Empty description')
        ? 'PlantUML 图为空'
        : result.errorMessage ?? 'PlantUML 语法错误';
      report(file, start + (result.errorLineNumber ?? 1), message);
    }
  } catch (error) {
    parserContext = undefined;
    report(file, start + 1, `PlantUML 校验失败。 ${error.message}`);
  } finally {
    delete context.source;
  }
}

function checkBlock(file, lines, opening, closing) {
  let diagram;
  let count = 0;
  for (let i = opening + 1; i < closing; i++) {
    const marker = lines[i].trim().match(/^@(start|end)(\w+)\b/);
    if (!marker) continue;

    const [, kind, type] = marker;
    if (kind === 'start') {
      if (diagram) report(file, diagram.start + 1, `缺少 @end${diagram.type}`);
      diagram = { start: i, type };
      count++;
    } else if (diagram?.type === type) {
      checkSyntax(file, lines, diagram.start, i);
      diagram = undefined;
    } else {
      report(file, i + 1, `${marker[0]} 没有匹配的 @start${type}`);
    }
  }
  if (diagram) report(file, diagram.start + 1, `缺少 @end${diagram.type}`);
  if (!count) report(file, opening + 1, 'PlantUML 代码块缺少图的开始标记（如 @startuml）');
  return count;
}

// Markdown indentation uses tab stops every four columns. Only expand the line used to
// recognize block boundaries; checkSyntax receives the original PlantUML text.
function expandTabs(line) {
  let added = 0;
  return line.replace(/\t/g, (_, index) => {
    const width = 4 - (index + added) % 4;
    added += width - 1;
    return ' '.repeat(width);
  });
}

function listContentOffset(line, offsets) {
  const indent = line.match(/^ */)[0].length;
  while (offsets.length && offsets.at(-1) > indent) offsets.pop();
  let offset = offsets.at(-1) ?? 0;
  let item;
  while ((item = /^ {0,3}(?:[-+*]|\d{1,9}[.)])( +|$)/.exec(line.slice(offset)))) {
    if (/^ {0,3}(?:(?:- *){3,}|(?:\* *){3,})$/.test(line.slice(offset))) break;
    const padding = item[1].length;
    // Empty items and items followed by five or more spaces use one column of padding.
    offset += item[0].length - padding + (padding >= 1 && padding <= 4 ? padding : 1);
    offsets.push(offset);
  }
  return offset;
}

function checkFile(file) {
  let content;
  try {
    content = readFileSync(file, 'utf8');
  } catch (error) {
    report(file, undefined, `无法读取 Markdown 文件。 ${error.message}`);
    return 0;
  }
  const lines = content.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  const listOffsets = [];
  let fence;
  let count = 0;
  for (const [i, raw] of lines.entries()) {
    const line = expandTabs(raw);
    if (!line.trim()) continue;
    if (fence && !line.startsWith(' '.repeat(fence.offset))) {
      if (fence.isPlantUml) report(file, fence.opening + 1, 'PlantUML 的 Markdown 代码块未闭合');
      fence = undefined;
    }
    const offset = fence?.offset ?? listContentOffset(line, listOffsets);
    const match = line.slice(offset).match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!match) continue;
    const [, marker, info] = match;
    if (!fence) {
      if (marker[0] === '`' && info.includes('`')) continue;
      fence = { marker, offset, opening: i, isPlantUml: /^(plantuml|puml)(?:\s|$)/i.test(info.trim()) };
    } else if (marker.startsWith(fence.marker) && /^ *$/.test(info)) {
      if (fence.isPlantUml) count += checkBlock(file, lines, fence.opening, i);
      fence = undefined;
    }
  }
  if (fence?.isPlantUml) report(file, fence.opening + 1, 'PlantUML 的 Markdown 代码块未闭合');
  return count;
}

const files = process.argv.slice(2);
if (files.includes('--help') || files.includes('-h')) {
  console.log(usage);
} else if (!files.length) {
  console.error(usage);
  process.exitCode = 1;
} else {
  try {
    let count = 0;
    for (const file of files) count += checkFile(file);
    if (!process.exitCode) {
      console.log(count ? `PlantUML 语法校验通过，共 ${count} 张图。` : '未找到 PlantUML 代码块（0 张图）。');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
