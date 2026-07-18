# Skills Profile 协议

`skills-profile.json` 描述项目期望使用的 Agent Skills。该文件适合纳入版本控制，用于比较不同开发环境与项目声明的差异。当前 schema 版本为 `1`。

## 示例

```json
{
  "schemaVersion": 1,
  "name": "frontend-project",
  "description": "Agent Skills desired state for the frontend project.",
  "policy": {
    "removeExtras": false,
    "manageUserScope": false
  },
  "skills": [
    {
      "name": "design-taste-frontend",
      "source": "Leonxlnx/taste-skill",
      "agentIds": ["codex", "claude-code"],
      "scope": "project",
      "mode": "symlink"
    }
  ]
}
```

仓库中另有可直接校验的 [示例文件](../examples/skills-profile.json)。

## 字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `schemaVersion` | 是 | 当前必须为 `1` |
| `name` | 是 | 配置集名称 |
| `description` | 否 | 配置集用途说明 |
| `policy.removeExtras` | 否 | 是否允许移除未声明 Skill，默认 `false` |
| `policy.manageUserScope` | 否 | 是否管理用户作用域，默认 `false` |
| `skills[].name` | 是 | 符合 Agent Skills 小写连字符规则的名称 |
| `skills[].source` | 否 | 可重新执行的安装来源标识；缺失时不能自动补装 |
| `skills[].agentIds` | 是 | 一个或多个目标 Agent ID |
| `skills[].scope` | 是 | `project` 或 `user` |
| `skills[].mode` | 是 | `symlink` 或 `copy` |

支持的 `agentIds` 为：

`codex`、`claude-code`、`gemini-cli`、`cursor`、`github-copilot`、`opencode`、`cline`、
`windsurf`、`roo`、`kiro-cli`、`continue`、`goose`。

同一名称可以在不同作用域中分别声明。同一 Skill 和作用域的 Agent 应合并到一个声明；
不要编写相互重叠或模式、来源冲突的重复声明。

`source` 会将 GitHub/GitLab URL、常见仓库简写和本地路径归一化后比较，但不验证远端
commit、tag 或安装内容 hash。相对本地路径按项目根解析；绝对路径通常不适合跨开发者
电脑共享。需要环境可移植性时，应使用所有开发者均可访问的远程来源，并在上游支持时
显式固定 revision。

## Diff 状态

| 状态 | 含义 | Apply 行为 |
| --- | --- | --- |
| `satisfied` | 当前安装满足声明 | 无操作 |
| `missing` | 缺少全部或部分目标 Agent 安装 | 有 source 时安装，否则跳过 |
| `mode-mismatch` | 安装模式与声明的 `copy`/`symlink` 不同 | 有 source 时按声明模式重新安装，否则跳过 |
| `mode-unknown` | 当前目标拓扑不足以证明安装模式 | 阻断自动覆盖，等待人工确认 |
| `source-mismatch` | 已安装来源与声明不同 | 有 source 时重新安装，否则跳过 |
| `source-unknown` | 无法可靠确定当前来源 | 拒绝覆盖 |
| `extra` | 当前安装未在 Profile 声明 | 仅在 `removeExtras: true` 时移除 |

## 安全语义

- `profile diff` 永远只读。
- Diff 同时输出 `hasDrift`、`hasActionableChanges` 和 `hasBlockedChanges`；兼容字段
  `hasChanges` 等同于 `hasActionableChanges`。
- 默认只比较项目作用域且不删除 extra。
- Profile apply 只能在交互 TUI 中确认执行；本版本没有非交互 apply。
- `source-unknown` 不会被自动覆盖。
- 同一声明中可安全收敛与被阻断的 Agent 会分别计划；例如安装缺失 Agent 时不会覆盖来源未知的现有 Agent。
- 生成命令前会比较物理 MutationFootprint；共享 `.agents/skills`、canonical
  目录或 symlink `realPath` 与 blocked Agent 重叠时拒绝整组写入。
- 模式按独立目标路径、`realPath` 和链接拓扑判断。单一 canonical 目录无法证明
  `symlink` 模式时报告 `mode-unknown`，不会制造永久的 `mode-mismatch`。
- 每一项写操作独立创建事务快照和 History。
- Apply 顺序执行；任一项验证失败后停止后续操作。
- 子操作有独立 Snapshot/History，但没有父批次逆序恢复；后续 operation 或路径冲突仍会
  阻止单项 Restore。
- 只有 `manageUserScope: true` 时，用户作用域才参与 diff/apply。

开启 `removeExtras` 或 `manageUserScope` 会显著扩大写入范围，必须经过代码评审并在 TUI 中核对最终计划。

## CLI

```bash
skills-console profile export [path] [--include-user] [--json]
skills-console profile validate [path]
skills-console profile diff [path] [--json]
```

CLI 默认路径为当前工作目录的 `./skills-profile.json`；TUI 默认使用 Inventory 识别到的
项目根。Export 默认只输出项目作用域；`--include-user` 将用户安装也写入 Profile。

`profile diff` 在期望状态满足时退出 `0`，存在可执行或 blocked drift 时退出 `2`，配置或运行错误退出 `1`。JSON 输出适合 CI 消费，但消费者应固定 Skills Console 版本并容忍新增字段。

## 兼容性

未知 `schemaVersion` 会被拒绝，不做隐式升级。对 schema 的破坏性修改必须增加版本号、迁移说明和测试，不能在 schema v1 中静默改变字段语义。
