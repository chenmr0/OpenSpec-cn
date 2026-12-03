# 测试设计执行规程（IT / UT）

> 本文件由主流程步骤7 在用户选择了 `IT`、`UT` 或 `IT+UT` 后按需加载；若步骤7 包含 `[步骤定制提示 - 前/后]`，其优先级高于本文档，冲突时一律以定制提示为准。

## 1. 前置检查

- `delta-it-design.md` 已存在则跳过 IT 侧派发；`delta-ut-design.md` 已存在则跳过 UT 侧派发（用户要求重新生成时，先删除已有产物再执行）。
- 全部跳过时直接进入步骤8。

## 2. 子代理调用定义（执行时替换占位符）

`<work_path>` 取步骤1 已确定的实际路径；派发前必须替换所有占位符。

**调用 A（IT 设计）**：
```
subagent_type: dt-designer
prompt: |
  执行 codespec-dt-design skill。
  参数：
  - test_type: it
  - work_path: <work_path>
  - req_doc: delta-design.md
  - module_path: <module_path>（无法确定时省略该行）

  附加约束（优先级高于 skill 默认流程）：
  - 跳过 skill 内的人工确认步骤，确认由主流程在步骤8 用户审查时统一进行。

  请按照 codespec-dt-design skill 的执行步骤完成IT用例设计，产出以下文件：
  1. <work_path>/delta-it-design.md

  完成后请返回：
  - design_doc: 产出的用例设计文档路径
```

IT 定位由 `dt-designer` 子代理自主执行 `codespec-dt-project-locate`（写 `.execution_context.yaml` 的 `step-it` 节），主 agent 不做预定位。

**调用 B（UT 设计）**：
```
subagent_type: codespec-plan-ut-design
prompt: |
  针对 <work_path>/delta-design.md（传入绝对路径）中的接口变更，
  生成UT用例设计到 <work_path>/delta-ut-design.md；
  module_path: <module_path>（无法确定时省略该行）。
```

UT 定位由该子代理自行触发 `codespec-ut-llm-wiki` skill；主 agent 不重复触发，也不得代替 skill 创建或写入 `.execution_context.yaml`。skill 未开启或未配置成功属于预期情况，子代理会跳过定位继续执行。

## 3. 并行派发与结果验收

**派发策略**：
- 仅 IT：派发调用 A
- 仅 UT：派发调用 B
- IT+UT：在同一条消息中并行发起调用 A + 调用 B（均设置 `run_in_background: true`）；**若运行环境不支持后台并行，退化为顺序派发：先 IT 设计，再 UT 设计**

**结构验收**（子代理结束后按实际派发侧核对，无需后续重复扫描）：
- **IT 侧**：读取 `delta-it-design.md`，确认包含测试因子分析章节（场景层/状态层/因子层）与用例描述结构（用例名称、路径、前置条件、操作步骤、预期结果、用例类型、实现说明）
- **UT 侧**：读取 `delta-ut-design.md`，确认包含 `## 1. 测试用例`、`## 2. 适配改造方案`、`## 3. 实施统计` 三章

**失败处理**：仅重跑失败侧（附上次失败原因摘要），成功侧产物保留，重试串行执行：
- IT 侧失败或章节缺失：重发调用 A，最多重试 2 次
- UT 侧失败或章节缺失：重发调用 B，最多重试 1 次
- 任一侧重试用尽仍失败时停止步骤7，向用户报告失败原因和已产出文件状态，不得无限重试
