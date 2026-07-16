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
| `skills[].source` | 否 | 可复现安装来源；缺失时不能自动补装 |
| `skills[].agentIds` | 是 | 一个或多个目标 Agent ID |
| `skills[].scope` | 是 | `project` 或 `user` |
| `skills[].mode` | 是 | `symlink` 或 `copy` |

同一名称可以在不同作用域中分别声明；完全重复或冲突的声明会在校验阶段拒绝。

## Diff 状态

| 状态 | 含义 | Apply 行为 |
| --- | --- | --- |
| `satisfied` | 当前安装满足声明 | 无操作 |
| `missing` | 缺少全部或部分目标 Agent 安装 | 有 source 时安装，否则跳过 |
| `source-mismatch` | 已安装来源与声明不同 | 有 source 时重新安装，否则跳过 |
| `source-unknown` | 无法可靠确定当前来源 | 拒绝覆盖 |
| `extra` | 当前安装未在 Profile 声明 | 仅在 `removeExtras: true` 时移除 |

## 安全语义

- `profile diff` 永远只读。
- 默认只比较项目作用域且不删除 extra。
- Profile apply 只能在交互 TUI 中确认执行；本版本没有非交互 apply。
- `source-unknown` 不会被自动覆盖。
- 每一项写操作独立创建事务快照和 History。
- Apply 顺序执行；任一项验证失败后停止后续操作。
- 只有 `manageUserScope: true` 时，用户作用域才参与 diff/apply。

开启 `removeExtras` 或 `manageUserScope` 会显著扩大写入范围，必须经过代码评审并在 TUI 中核对最终计划。

## CLI

```bash
skills-console profile export [path] [--include-user] [--json]
skills-console profile validate [path]
skills-console profile diff [path] [--json]
```

默认路径为当前项目根的 `skills-profile.json`。Export 默认只输出项目作用域；`--include-user` 将用户安装也写入 Profile。

`profile diff` 在期望状态满足时退出 `0`，存在可执行 drift 时退出 `2`，配置或运行错误退出 `1`。JSON 输出适合 CI 消费，但消费者应固定 Skills Console 版本并容忍新增字段。

## 兼容性

未知 `schemaVersion` 会被拒绝，不做隐式升级。对 schema 的破坏性修改必须增加版本号、迁移说明和测试，不能在 schema v1 中静默改变字段语义。
