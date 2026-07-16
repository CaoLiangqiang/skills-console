# Skills Console 架构说明

本文描述 `0.4.0` 的实际实现、信任边界和故障语义。产品介绍与命令入口见 [README](../README.md)，部署和发布操作见 [运维与发布手册](OPERATIONS.md)。

## 1. 系统边界

Skills Console 是单机、单进程的 Node.js 应用，没有服务端、数据库、守护进程或产品遥测。它由三个边界清晰的部分组成：

1. 扫描器只读本地 Agent Skill 根目录，生成统一 Inventory。
2. TUI/CLI 消费 Inventory，提供查看、诊断和期望状态能力。
3. 变更适配器委托固定版本的 `skills` CLI 写入，并由事务层备份、记录和复扫验证。

```text
Agent Skill roots ──read──> filesystem adapters ──> Inventory
                                                    │
                                      ┌─────────────┴─────────────┐
                                      │                           │
                                  Ink TUI                  non-interactive CLI
                                      │
                               application use cases
                                      │
                           snapshot → skills CLI → rescan
                                      │
                              History + verification
```

本地文件系统而非上游终端文本是安装状态的事实来源。上游 CLI 的退出码是执行信号，不能单独代表状态已经改变。

## 2. 代码分层

```text
src/
├── cli.tsx                    # 进程入口、TTY/CLI 分流
├── cli-commands.ts            # 非交互命令与退出码
├── version.ts                 # 应用显示版本
├── ui/                        # Ink 页面、向导和键盘交互
├── application/               # 清单、操作、Profile、历史、备份和恢复用例
├── domain/                    # Inventory、Profile、Operation 类型和规则
├── adapters/
│   ├── filesystem/            # Agent registry、SKILL.md、lock 与目录扫描
│   └── skills-cli/            # 命令计划、执行器和来源预览解析
└── platform/                  # 环境检测、XDG 路径和脱敏
```

Domain 不依赖 Ink 或具体外部 CLI。UI 只编排 use case；文件系统、副进程和持久化行为集中在 adapter/application 层，因此核心规则可以在非 TTY 和临时目录中测试。

## 3. Inventory 读取模型

启动或刷新时执行以下流程：

1. 解析当前目录向上的 `.git`，确定项目根；没有 Git 根时使用当前目录。
2. 检测 OS、WSL、Node、`npx` 和各 Agent 的命令、配置标记及已有私有目录。
3. 合并同一物理路径被多个 Agent 共享的根目录。
4. 扫描包含 `SKILL.md` 的目录或软链接，解析 YAML frontmatter 和 `skills-lock.json` 来源。
5. 按 realpath 去重，保留一个 Skill 的多个安装实例、作用域、Agent 归属和有效性。
6. 将无权限、无效 manifest、断链、重复或覆盖等问题转为诊断，不因单个根失败而终止全部扫描。

根目录分为 `agent`、`shared`、`system` 和 `plugin-cache`。可变性来自 registry 声明与实际写权限的共同约束；`system` 和 `plugin-cache` 始终只读。

## 4. 上游 CLI 集成

`skills` 固定为直接依赖 `1.5.17`。运行时通过 Node 模块解析得到该包的 `bin/cli.mjs`，再由当前 Node 可执行文件启动；界面将同一计划显示为熟悉的 `npx skills@1.5.17 ...` 形式。

每个命令计划包含：

- executable 与独立 args 数组；
- cwd、环境变量和是否修改文件系统；
- 操作类型、Skill、Agent、作用域和来源；
- 由相同参数生成并脱敏的 displayCommand。

执行器使用 `spawn(..., {shell: false})`，并设置 `DISABLE_TELEMETRY=1` 和 `DO_NOT_TRACK=1`。Skill 名称和 Agent ID 必须满足小写连字符格式，来源拒绝控制字符。产品不会执行来源仓库中的 Skill 脚本。

## 5. 写操作事务

安装、更新、移除和可逆 Doctor 修复都遵循同一个安全框架：

```text
构建计划 → 展示预览/确认 → 解析允许写入的根
        → 创建快照和进行中 History
        → 执行外部 CLI 或内部可逆修复
        → 重新扫描 Inventory
        → 完成快照中的新增路径清单
        → 记录退出码、脱敏日志和验证结论
```

快照保存已有目录内容、原路径、realpath、作用域和软链接元数据。恢复时先删除本次新增路径，再恢复旧内容。所有目标必须位于该快照记录的允许根内；备份内容也必须位于快照目录内。软链接原目标不存在时，以普通目录恢复内容并记录 fallback。

验证状态有三种：

- `verified`：安装目标存在，或被移除的可变实例已消失。
- `failed`：外部命令失败、上游报告 no-op，或复扫状态与预期冲突。
- `indeterminate`：更新后 Skill 仍存在，但当前没有可靠的内容级版本证明。

上游即使退出 `0`，只要输出匹配已知 no-op 语义也会判为失败。

## 6. History 与数据持久化

默认数据根为 `~/.local/share/skills-console/`；设置 `XDG_DATA_HOME` 时使用 `$XDG_DATA_HOME/skills-console/`。

```text
skills-console/
├── history/<operation-id>.json
└── backups/<snapshot-id>/
    ├── snapshot.json
    └── content/<entry-id>/...
```

History JSON 和 snapshot manifest 均带 `schemaVersion: 1`。操作日志在落盘前移除控制序列并脱敏，最多保留最后 200 行。当前版本没有自动保留期限，容量治理由运维人员负责，删除前应确认不再需要回滚。

## 7. Profile 期望状态

Profile schema v1 将 Skill 名称、可复现来源、目标 Agent、作用域和安装模式声明为项目期望状态。Diff 完全只读；Apply 将 drift 编译为安装、移除或跳过计划并顺序执行：

- 缺失或来源不一致但没有 source 时跳过；
- 来源未知时拒绝覆盖；
- 默认不删除 extra，只有 `removeExtras: true` 才生成移除计划；
- 默认忽略用户作用域，只有 `manageUserScope: true` 才管理；
- 每项变更拥有独立快照；任一验证失败后停止后续操作。

完整协议见 [PROFILES](PROFILES.md)。

## 8. 安全与隐私

主要信任边界是本地文件系统、用户提供的来源和受版本约束的上游 CLI。

- 不使用 shell 字符串拼接，减少命令注入面。
- 不跟随越界软链接执行删除或恢复。
- 只向 registry 明确标记为 mutable 的根写入。
- 备份失败、路径越界或目标冲突时 fail closed。
- 日志中的 URL 凭据、token 和敏感参数先脱敏再持久化。
- 产品本身不上传本地路径、Skill 元数据或使用情况。
- 上游依赖仍属于供应链边界；升级 `skills` 必须重新执行完整发布验证。

## 9. 已知边界

- 更新没有内容 hash 或上游 commit 的强验证，结果可能是 `indeterminate`。
- 来源清单解析依赖 `skills@1.5.17` 的人类可读输出；固定版本降低但不能消除格式风险。
- 目前没有跨进程锁；同一数据根不应并发执行多个写操作。
- History/backup 没有自动清理策略。
- Windows 原生的路径与软链接权限尚未完成发布验收。
- JSON Inventory 当前由领域模型直接序列化，消费者应固定 Skills Console 版本并容忍新增字段。

## 10. 质量门禁

核心扫描、frontmatter、lock、命令构建/执行、操作验证、备份/恢复、Doctor、Profile 和 CLI 均由 Vitest 覆盖。自动化测试使用临时 HOME/XDG 与 fake process，不接触真实用户 Skill 目录。每次交付至少执行类型检查、测试、构建、tarball 清单检查和隔离安装冒烟测试。
