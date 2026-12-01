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
    description: '将简略 AR 初稿完善为结构化架构需求文档 ar.md，为后续 /codespec/plan 提供输入。',
    instructions: designInstructions,
    license: 'MIT',
    compatibility: '需要 codespec CLI。',
    metadata: { author: 'codespec', version: '1.0' },
  };
}

export function getOpsxDesignCommandTemplate(): CommandTemplate {
  return {
    name: 'OPSX: Design',
    description: '完善 AR 初稿 - 需求背景、变更内容、实现约束与澄清记录',
    category: 'Workflow',
    tags: ['workflow', 'ar', 'design'],
    content: designInstructions,
  };
}
