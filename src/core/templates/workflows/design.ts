/**
 * Design Workflow Template
 *
 * Refines a rough AR draft into a complete architecture requirement document.
 */
import { readFileSync } from 'node:fs';
import type { SkillTemplate, CommandTemplate } from '../types.js';

const designInstructions = readFileSync(
  new URL('./design.md', import.meta.url),
  'utf-8'
)
  .replace(/\r\n/g, '\n')
  .trimEnd();

export function getOpsxDesignSkillTemplate(): SkillTemplate {
  return {
    name: 'codespec-design',
    description: '将简略的分配需求（AR）完善为结构化需求规格（delta-spec.md）、现状分析报告（analysis.md）、软件设计（delta-design.md）及配套测试设计，为后续 /codespec:plan 提供输入。',
    instructions: designInstructions,
    license: 'MIT',
    compatibility: '需要 codespec CLI。',
    metadata: { author: 'codespec', version: '1.0' },
  };
}

export function getOpsxDesignCommandTemplate(): CommandTemplate {
  return {
    name: 'OPSX: Design',
    description: 'AR 需求设计 - 需求规格、现状分析、软件实现与 DFX 设计、测试设计',
    category: 'Workflow',
    tags: ['workflow', 'ar', 'design'],
    content: designInstructions,
  };
}
