/**
 * Writing Plans (Subagent) External Skill Template
 *
 * Quality-first planning skill for subagent-driven execution.
 * Splits requirements into minimal tasks referencing delta-spec / delta-design
 * and assigns per-subagent responsibilities from `codespec apply-subagent flow`.
 */
import type { SkillTemplate } from '../types.js';

const writingPlansSubagentInstructions = `# 编写计划

## 概述

基于 \`delta-spec.md\`（规格文档，旧格式：\`spec.md\`）、\`delta-design.md\`（设计文档，旧格式：\`design.md\`）以及可能存在的 \`delta-ut-design.md\`（单测设计文档），编写极简、可执行的实现计划 \`tasks.md\`。

计划**只做两件事**：
1. **任务拆分**：把需求拆成哪些可独立验证的交付任务；
2. **分工与依据索引**：参考 \`codespec apply-subagent flow\` 返回的实际流程图，明确每个任务中**各个子智能体（subagent）分别负责什么**，以及各自对应引用 \`delta-spec.md\` / \`delta-design.md\` / \`delta-ut-design.md\` 的哪些章节。

**绝不写具体实现**：具体实现细节已由 \`delta-design.md\` 承载，计划中**只引用章节、不复述内容**。计划文档不是代码生成文档，不提前替实现者编写代码，禁止写伪代码。DRY。YAGNI。

**开始时宣布：** "我正在使用 writing-plans-subagent 技能创建实现计划。"

**计划保存位置：** \`codespec/changes/<name>/tasks.md\`
- （用户对计划位置的偏好优先于此默认值）

## 前置步骤：获取执行流程（必须先做）

在拆分任务和编写计划之前，**必须先运行**以下命令获取本项目实际生效的 per-task 执行流程图（dot 图）：

\`\`\`bash
codespec apply-subagent flow
\`\`\`

**动态解析原则（严禁写死 subagent 名称）：**
- 返回的 dot 流程图可能经过用户自定义（例如拆出独立的单测生成 subagent，或新增如 \`ut-spec-review\` 等自定义审查/验证节点，或精简部分节点），**一切以本次命令实际返回的流程图为准**。
- 从 dot 图中提取 \`per-task\`（单个任务循环内）出现的所有子智能体节点名称、执行顺序与职责角色，原样用于后续任务的 **子智能体分工**。
- **严禁硬编码或编造流程图中不存在的 subagent 名称**，也**不得遗漏**用户自定义新增的 per-task 节点。
- 流程图中位于所有任务结束后的全局收尾节点（如最终整体审查、QA 任务、IT 测试等）属于变更级阶段，无需重复写入单个任务的分工中。

**职责隔离原则（关键）：**
- **是否写 UT 以 \`delta-ut-design.md\` 是否存在为准**：若不存在 \`delta-ut-design.md\`，说明用户选择了不写 UT，**请勿安排编写任何单元测试**（业务实现 subagent 亦不编写单元测试，且不填写单测生成/单测审查相关分工）。
- 当存在 \`delta-ut-design.md\` 且流程图中存在**分工独立的多个执行类 subagent**（例如业务代码生成与单元测试生成分属不同 subagent）时，必须在每个任务的分工中**显式划清边界**：
  - 业务实现 subagent：**只负责实现业务代码，严禁编写单元测试**；
  - 单测生成 subagent：**只负责编写单元测试，不修改业务代码**；
  - 各类审查 subagent（规格审查、单测审查、代码质量审查以及用户自定义的任意审查节点）：各自只承担对应节点的审查职责，并标明审查依据。
- 只有当存在 \`delta-ut-design.md\` 且流程图中**不存在**独立的单测生成 subagent 时，才由业务实现 subagent 一并完成单测。

## 任务划分原则

在获取执行流程并通读 \`delta-spec.md\` / \`delta-design.md\`（及可能存在的 \`delta-ut-design.md\`）后，必须按以下顺序执行：

**第一步：设计任务拆分**
- 按业务能力/状态流/接口契约划分任务，不按"一个函数一个任务"划分
- 推荐总任务数 2–4 个；小变更可以更少
- 每个任务修改范围不超过一个组件
- 每个任务建议完成 200~300 行代码修改，覆盖 2–5 个验收场景，涉及 1–5 个主要文件
- 每个任务对应至少一个可独立验证的业务能力或技术闭环，相关功能可以合并在一个任务中完成
- 任务内部可以包含多个文件变更，但必须形成一个可测试、可审查的完整交付单元
- **不建议将头文件、数据结构定义作为单独的任务**
- 明确各任务间的执行顺序（串行或并行），体现到任务粒度即可：仅当任务间无前置依赖且修改范围无冲突时标为并行，存在依赖或可能冲突时一律标为串行

**任务拆分示范：**

*✓ 正确示例：*
> 任务 1：本地层提供查询功能消息接口<br>
> 任务 2：本地层实现信息获取与计算逻辑<br>
> 任务 3：中心层实现从本地层查询数据并存储

**第二步：编写精简计划**
- 严格按照第一步确定的任务清单，按下方任务结构编写每个任务
- 禁止重新拆分、合并或调整任务边界
- 每个任务的 **子智能体分工** 严格对齐 \`codespec apply-subagent flow\` 返回的 per-task 节点

<!-- @plan-subagent-dt-start -->
## 测试约定

本节集中说明测试相关要求，根据测试策略与 \`codespec apply-subagent flow\` 返回的流程图确定单测归属。

### 测试约束

- **禁止将单元测试作为独立任务**
- 任务拆分时，单元测试归属在对应功能任务内（由该任务中负责单测的 subagent 完成），不单独成任务
- **不存在 \`delta-ut-design.md\` 即说明用户选择了不写 UT**：请勿写 UT。任务中严禁出现"编写失败的测试"、"运行测试验证失败"、"运行测试验证通过"、"编写单元测试"等测试步骤，严禁填写测试文件路径、测试命令、单测编写/单测审查分工或 \`delta-ut-design.md\` 引用

**任务拆分错误示例（禁止将单元测试作为独立任务）：**
> 任务 1：本地层提供查询功能消息接口<br>
> 任务 2：本地层实现信息获取与计算逻辑<br>
> 任务 3：中心层实现从本地层查询数据并存储<br>
> 任务 4：单元测试补充　← **错误：禁止将单测作为独立任务**

### 测试要求与子智能体归属

**仅当存在 \`delta-ut-design.md\`（用户选择写 UT）时，按 \`codespec apply-subagent flow\` 实际返回的流程图分配单测职责：**
- **流程图中存在独立的单测生成 subagent**：
  - 将本任务的单元测试编写职责及 \`delta-ut-design.md\` 用例映射**明确归属到该单测生成 subagent**（原样使用流程图中的 agent 名称）；
  - 在业务实现 subagent 分工中**显式注明「仅实现业务代码，不编写单元测试」**，避免业务实现 subagent 越界包办单测；
  - 若流程图中包含单测审查类节点（如用户自定义的新增单测审查 subagent），按节点原名列出其审查依据（对齐本任务引用的 \`delta-ut-design.md\` 章节）。
- **流程图中不存在独立的单测生成 subagent**：
  - 在业务实现 subagent 分工中注明随本任务一并完成单元测试，用例对齐 \`delta-ut-design.md\`。
- 测试通过是任务完成的验收条件之一。

### 测试用例对齐

- 当 \`delta-ut-design.md\` 存在时，在负责编写单元测试的 subagent 分工下使用如下模板引用（只引章节标题，不复制用例正文）：
  \`\`\`markdown
  - 参考 [delta-ut-design.md](codespec/changes/<name>/delta-ut-design.md) 中的测试用例，编写以下测试用例：
    - x.x.x 标题1
    - x.x.x 标题2
  \`\`\`
- **不存在 \`delta-ut-design.md\` 时，说明用户选择了不写 UT，请勿写 UT**，不要在任务中生成任何单测用例映射或单测相关分工。
- 对于只涉及结构体、头文件修改的纯定义任务，无需编写测试，在单测相关 subagent 分工中注明 \`本任务为纯定义任务，无需编写测试，跳过\`。

### 自检测试项

- **规格覆盖度**：检查每个 WHEN/THEN 场景是否在计划中有对应的任务覆盖
- **测试用例完整性与归属**：存在 \`delta-ut-design.md\` 时，逐项核对 \`delta-ut-design.md\` 中的用例设计章节，确认每一个测试用例在 \`tasks.md\` 中都已分配到对应任务的单测负责 subagent 下；当流程存在独立单测生成 subagent 时，确认未将单测误分配给业务实现 subagent。不存在 \`delta-ut-design.md\` 时，确认全篇未安排任何 UT 编写内容
<!-- @plan-subagent-dt-end -->

## 计划文档头部

**每个计划必须以此头部开始：**
- \`## 2. 任务执行顺序\` 使用精简的 Mermaid \`flowchart LR\` 流程图表示，**仅体现到任务粒度**（节点只写任务编号与名称，不展开任务内部步骤或子智能体流程）。
- 串行用箭头连接（如 \`T1 --> T2\`）；并行从同一前置节点分叉或作为并列起点（如 \`T1 --> T2\` 且 \`T1 --> T3\`，仅在无依赖且修改范围无冲突时并行）；全部串行时直接画成单链即可。

\`\`\`\`markdown
# [功能名称] 实现计划

> 任务标题使用复选框（\`### [ ]\`）语法来跟踪进度。完成任务后，更新任务文件中的任务状态，将未完成标记 \`[ ]\` 改为已完成标记 \`[x]\`

**目标：** [一句话说明本次变更要达成的业务/技术结果]

---

## 1. 职责边界
- 严格按 \`codespec apply-subagent flow\` 流程图与各任务标注的子智能体分工执行，各子智能体只完成自身职责，不得越界代劳其他子智能体的工作。
- 禁止为了完成本次需求进行无关重构。
- 禁止修改与本次需求无关的核心文件；如必须修改，先在任务回传中说明原因。
- 遵循现有代码风格、错误码风格、日志风格和测试组织方式。
- 如果发现更合适的文件归属，必须说明依据，不得直接大规模迁移。

## 2. 任务执行顺序

\`\`\`mermaid
flowchart LR
    T1["任务 1：[任务名称]"] --> T2["任务 2：[任务名称]"]
    T1 --> T3["任务 3：[任务名称]"]
    T2 --> T4["任务 4：[任务名称]"]
    T3 --> T4
\`\`\`

---
\`\`\`\`
<WRITING_PLAN_EXPLAINS>

## 任务结构

每个任务保持极简，仅包含以下字段：

\`\`\`markdown
### [ ] 任务 N：[任务名称：建议使用"业务能力 + 技术动作"命名]

**任务目标：**
[1–2 句话说明本任务要交付的完整能力与职责边界。只写做什么，不写实现细节——具体实现已写入 delta-design.md，执行时由对应子智能体直接读取设计文档。]

**依据：**
- 规格：\`codespec/changes/<name>/delta-spec.md\`（旧格式：\`spec.md\`）1.1 规则名称 / 场景名称
- 设计：\`codespec/changes/<name>/delta-design.md\`（旧格式：\`design.md\`）2.1 决策 / 设计名称 / 接口变更
- 单测设计（仅当存在 \`delta-ut-design.md\` 时填写）：\`codespec/changes/<name>/delta-ut-design.md\` x.x.x 用例标题1、x.x.x 用例标题2

**子智能体分工（按 \`codespec apply-subagent flow\` 实际 per-task 节点顺序）：**
- \`<流程图中的业务实现 subagent 名称>\`：仅实现本任务业务代码，具体实现参考上方 \`delta-design.md\` 引用章节。（当流程存在独立单测生成 subagent 或不存在 \`delta-ut-design.md\` 时，必须注明：**不编写单元测试**）
- \`<流程图中的单测生成 subagent 名称（仅当流程存在且存在 delta-ut-design.md 时填写）>\`：仅编写本任务单元测试（不修改业务代码），用例对齐上方 \`delta-ut-design.md\` 引用章节。
- \`<流程图中的审查类或其他自定义 subagent 名称（按实际节点逐项列出）>\`：[一句话说明本任务审查/处理依据，如：对照 \`delta-spec.md\` 1.1 检查规格合规 / 对照 \`delta-ut-design.md\` x.x.x 检查单测覆盖 / 编译质量门禁]

**预估代码量：** ~[数字]行
\`\`\`

**分工填写说明：**
- 模板中的 \`<...>\` 为占位说明，生成 \`tasks.md\` 时**必须替换为 \`codespec apply-subagent flow\` 返回的 dot 图中真实的 agent 名称**，并保持流程图中的先后顺序。
- 用户自定义新增的任意 per-task 节点（例如 \`ut-spec-review\` 或其他审查/验证/生成节点）都必须按其原名如实列入，并写明一句话职责与对应文档引用；流程图中**不存在**的节点不要写入。
- **若不存在 \`delta-ut-design.md\`，说明用户选择了不写 UT，请勿写 UT**：不填写单测生成及单测专属审查节点分工，业务实现 subagent 明确标注**不编写单元测试**；若存在 \`delta-ut-design.md\` 但某任务为纯定义任务，则注明无需编写测试并跳过单测相关节点。

## 禁止占位符与禁止内容

每个任务都必须精简、明确、无冗余。以下是**计划缺陷**——绝不要写出来：
- "待定"、"TODO"、"后续实现"、"补充细节"
- "添加适当的错误处理" / "添加验证" / "处理边界情况"
- "类似任务 N"（每个任务需自包含引用——执行者可能单独读取当前任务）
- 编造流程图中不存在的 subagent 名称，或残留未替换的 \`<...>\` 占位符
- 大段复制 \`delta-spec.md\` 的验收条件、\`delta-design.md\` 的设计说明或方案对比、\`delta-ut-design.md\` 的用例正文

同样禁止**耦合具体实现**：\`tasks.md\` 只做任务拆分、文档章节引用与子智能体分工，不承载实现细节。具体实现已写入 \`delta-design.md\`，任务中禁止复述或转写设计内容——禁止写代码或伪代码、禁止罗列函数内部动作（如"提取 XX、调用 XX、记录 XX"、"先解析字段再判断标志位最后回填结构体"）、禁止展开算法步骤、判断分支、字段处理顺序。需要实现细节时直接引用 \`delta-design.md\` 对应章节，由执行阶段的 subagent 自行读取。

任务结构中**禁止出现**以下实现导向的章节，这些内容属于执行阶段，由对应子智能体读取 \`delta-design.md\` 后自行确定：
- **涉及文件**（文件清单 / 文件职责表）
- **修改入口**（函数 / 类 / 方法 / 状态机节点）
- **执行步骤**（分步操作、编译命令、测试命令等步骤列表）

## 注意事项
- 每个任务只写：职责边界 + 文档章节引用 + 按 \`codespec apply-subagent flow\` 确定的子智能体分工
- 绝不写具体实现，实现细节一律引用 \`delta-design.md\`
- 当流程图区分了业务实现与单测生成 subagent 时，必须明确职责边界，防止业务实现 subagent 包办单测
- DRY、YAGNI

## 自检

编写完整计划后，以全新视角逐项对照检查。这是你自己执行的检查清单——不是子代理调度。

**1. 规格覆盖度：** 浏览 \`delta-spec.md\`（旧格式：\`spec.md\`）中的每个需求和 WHEN/THEN 场景，确认均有对应任务覆盖。列出并补齐所有遗漏。

**2. 流程与分工一致性：** 对照 \`codespec apply-subagent flow\` 返回的 dot 流程图，逐个任务检查 **子智能体分工**：
- 列出的 per-task subagent 名称与顺序是否与流程图一致（无编造、无遗漏用户自定义节点）？
- 若不存在 \`delta-ut-design.md\`，是否确认全篇未安排任何单元测试编写内容与单测相关分工，且业务实现 subagent 注明不编写单元测试？
- 若存在 \`delta-ut-design.md\` 且流程图存在独立单测生成 subagent，是否已显式限制业务实现 subagent **不编写单元测试**，并将单测职责归属给单测生成 subagent？

**3. 精简度与占位符扫描：** 搜索计划中的红旗——上方"禁止占位符与禁止内容"中的任何模式（占位符、实现细节、伪代码、涉及文件、修改入口、执行步骤、大段复制文档内容）。发现即删除或压缩为章节引用。

**4. 文档引用与执行顺序准确性：**
- 核对每个任务引用的 \`delta-spec.md\` / \`delta-design.md\` / \`delta-ut-design.md\` 章节编号与标题是否真实存在且准确。
- 核对 \`## 2. 任务执行顺序\` 是否覆盖全部任务、仅体现到任务粒度，且标注为并行的任务间无前置依赖与修改冲突。

如果发现问题，直接内联修复。无需重新审查——修好继续推进。如果发现规格中的需求没有对应任务，就添加任务。

## 执行交接

保存计划后，提供简短交接：
"计划已完成并保存到 \`codespec/changes/<name>/tasks.md\`。"`;

export function getWritingPlansSubagentSkillTemplate(): SkillTemplate {
  return {
    name: 'writing-plans-subagent',
    description: 'writing-plans (quality-first / subagent mode)',
    instructions: writingPlansSubagentInstructions,
    license: 'MIT',
    compatibility: '无特殊依赖。',
    metadata: { author: 'superpowers', version: '1.0' },
  };
}
