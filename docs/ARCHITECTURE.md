# Skills Console 架构说明

本文描述当前代码的实际实现、信任边界和故障语义；正式发布版本以
`package.json` 为准。产品能力合同见 [PRODUCT](PRODUCT.md)，命令入口见
[README](../README.md)，部署和发布操作见 [运维与发布手册](OPERATIONS.md)。

## 1. 系统边界

Skills Console 是单机本地 Node.js 应用，没有服务端、数据库、守护进程或产品遥测。主
进程按需启动随包安装的 `skills` 子进程，但不存在常驻后台服务。系统由三个边界清晰的
部分组成：

1. 扫描器只读本地 Agent Skill 根目录，生成统一 Inventory。
2. TUI/CLI 消费 Inventory，提供查看、诊断和期望状态能力。
3. 变更适配器委托固定版本的 `skills` CLI 写入，并由事务层加锁、备份、记录和复扫验证。

```text
Agent Skill roots ──read──> filesystem adapters ──> Inventory
                                                    │
                                      ┌─────────────┴─────────────┐
                                      │                           │
                                  Ink TUI                  non-interactive CLI
                                      │
                               application use cases
                                      │
                  write lease → snapshot → skills CLI → rescan
                                      │
                     after fingerprint + History + verification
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
└── platform/                  # 环境、XDG、指纹、私有存储、写租约和脱敏
```

Domain 不依赖 Ink 或具体外部 CLI。UI 只编排 use case；文件系统、副进程和持久化行为集中在 adapter/application 层，因此核心规则可以在非 TTY 和临时目录中测试。

## 3. Inventory 读取模型

启动或刷新时执行以下流程：

1. 解析当前目录向上的 `.git`，确定项目根；没有 Git 根时使用当前目录。
2. 检测 OS、WSL、Node、随包 `skills@1.5.17` 后端和各 Agent 的命令、配置标记及已有
   私有目录。
3. 合并同一物理路径被多个 Agent 共享的根目录。
4. 扫描包含 `SKILL.md` 的目录或软链接，解析 YAML frontmatter 和 `skills-lock.json` 来源。
5. 按 realpath 去重，保留一个 Skill 的多个安装实例、作用域、Agent 归属和有效性。
6. 将无权限、无效 manifest、断链、重复或覆盖等问题转为诊断，不因单个根失败而终止全部扫描。

根目录分为 `agent`、`shared`、`system` 和 `plugin-cache`。可变性来自 registry 声明与实际写权限的共同约束；`system` 和 `plugin-cache` 始终只读。

Inventory 将“底层操作名称”和“展示/分组身份”分开：普通 Skill 的两者相同；插件缓存
Skill 的 `skillName` 保留 manifest 原值，`inventoryName` 则根据缓存布局限定为
`<plugin>:<skill>`。有效副本计算、分组、搜索和重复诊断使用限定身份，Profile、lock
匹配及实际写操作继续使用原始名称。这样既不会把不同插件的 `index` 合并，也不会把带
命名空间的展示值错误传给固定上游 CLI。

扫描根与写入目标是两个不同契约。Agent registry 为每个受支持 Agent 显式声明
`installTargets.project`、`installTargets.user` 和 pinned upstream `skillsDirKey`；
TargetResolver 即使在 Agent 未被检测到时也能解析 `skills@1.5.17` 的写入路径。
额外扫描到的旧目录不能作为安装成功的证据。

## 4. 上游 CLI 集成

`skills` 固定为直接依赖 `1.5.17`。运行时通过 Node 模块解析得到该包的 `bin/cli.mjs`，
再由当前 Node 可执行文件启动，不调用 `npx` 做运行时下载。命令预览为兼容上游使用习惯
仍可显示 `npx skills@1.5.17 ...` 形式，但 executable 始终指向随包安装的固定后端。

每个命令计划包含：

- executable 与独立 args 数组；
- cwd、环境变量和是否修改文件系统；
- 操作类型、Skill、Agent、作用域和来源；
- 由相同参数生成并脱敏的 displayCommand。

Update 不直接采用一个缺少上下文的上游“全部更新”命令。`update-planning` 先从当前
Inventory 中筛选所选作用域的 mutable 安装，要求所有相关安装都有来源、归一化来源唯一
且 Agent 集合可证明，再验证链接拓扑能由一个 copy/symlink 请求无损重放。计划随后用
这些证据构造固定来源的 `skills add`。任一前提不成立时，不创建可执行计划；执行后仍
只能证明目标、模式和来源，不能证明内容 revision/hash，因此结果为 `indeterminate`。

执行器使用 `spawn(..., {shell: false})`，并设置 `DISABLE_TELEMETRY=1` 和 `DO_NOT_TRACK=1`。Skill 名称和 Agent ID 必须满足小写连字符格式，来源拒绝控制字符。产品不会执行来源仓库中的 Skill 脚本。

## 5. 写操作事务

安装、更新、移除和可逆 Doctor 修复都遵循同一个安全框架：

```text
构建计划 → 展示预览/确认 → 获取 dataRoot 写租约
        → 解析 MutationFootprint → 创建 before 快照和进行中 History
        → 执行外部 CLI 或内部可逆修复
        → 重新扫描 Inventory
        → 记录全部 target 的 after 指纹和 control-state revision
        → 记录退出码、脱敏日志和验证结论 → 释放租约
```

写租约以 `dataRoot/.write-lock/` 为边界，使用 nonce、owner PID/process start ID、
heartbeat、child registration 和 recovery gate 防止并发 writer、PID 复用及迟到释放。
不同 dataRoot 之间不互斥，因此同一组 Skill 根不得同时由多个自定义 dataRoot 管理。
Linux/WSL 使用 `/proc` process-start ID 识别 PID reuse；其他系统缺少等价信号时保守
fail closed，不会冒险回收可能仍有效的锁。

Snapshot v2 保存明确的 logical/mutation path、before/after 文件树指纹、原始表示和备份
payload；项目或用户 lockfile 也属于操作 footprint。只有 `finalized + safe` 的 v2 Snapshot
可以恢复。恢复前会一次性完成路径、当前 after 指纹、备份指纹和 control-state
revision/lastOperationId 校验；随后创建 rescue snapshot，通过目标同目录内的
staging/quarantine 提交。提交失败会尝试回滚；自动回滚不完整时保留 rescue 与
quarantine 证据并记录 `partially-restored`。

Legacy v1 Snapshot 没有可信 post-state，继续可读取和审计，但自动恢复始终返回
`SNAPSHOT_LEGACY_UNVERIFIED` 且不写目标。

验证状态有三种：

- `verified`：被移除的精确目标及选中可变实例已消失，或内部修复已得到强证明。
- `failed`：外部命令失败、上游报告 no-op，或复扫状态与预期冲突。
- `indeterminate`：安装的精确 footprint 路径存在，或更新后 Skill 仍存在，但当前没有可靠的来源/hash/内容级证明。

上游即使退出 `0`，只要输出匹配已知 no-op 语义也会判为失败；Remove 若没有任何
Snapshot target 产生 before/after 变化，同样判为 no-op failure。

## 6. History 与数据持久化

默认数据根为 `~/.local/share/skills-console/`；设置 `XDG_DATA_HOME` 时使用 `$XDG_DATA_HOME/skills-console/`。

```text
skills-console/
├── .write-lock/owner.json
├── state.json
├── history/<record-id>.json
└── backups/<snapshot-id>/
    ├── snapshot.json
    └── content/<entry-id>/...
```

现有操作 History 保持 schema v1 字节兼容；Snapshot writer 使用 schema v2，恢复行为写入
独立的 schema v2 Restore History，不覆盖原操作事实。底层 reader 显式区分 v1、v2、
损坏和未来 schema；当前 TUI 操作列表只展示 schema-v1 operation，并把成功 Restore
投影为 `restored`，独立 Restore/malformed/future record 需从数据根审计。操作日志在
落盘前移除控制序列并脱敏，最多保留最后 200 行。当前没有自动保留期限，容量治理由运维
人员负责，删除前应确认不再需要恢复或审计。

## 7. Profile 期望状态

Profile schema v1 将 Skill 名称、可重新执行的来源标识、目标 Agent、作用域和安装模式
声明为项目期望状态。来源标识不证明 commit 或内容 revision。Diff 完全只读；Apply 将
drift 编译为安装、移除或跳过计划并顺序执行：

- 缺失或来源不一致但没有 source 时跳过；
- 来源未知时拒绝覆盖；
- 可执行 Agent 与来源/模式证据不足的 Agent 分开计划，blocked 目标不会被自动覆盖；
- Apply 在生成命令前计算实际物理 MutationFootprint；actionable 路径与 blocked
  安装的 `path`、`realPath` 或预期 target 会先按现有节点/最近父目录 canonicalize；
  包括 macOS `/var`/`/private/var` 别名在内的物理重叠会让整组写入 fail closed；
- 安装模式按独立目标路径的 `linkKind`/`realPath` 拓扑判断；单一逻辑根无法证明
  symlink 模式时报告 unknown，而不是误报 mismatch；
- 默认不删除 extra，只有 `removeExtras: true` 才生成移除计划；
- 默认忽略用户作用域，只有 `manageUserScope: true` 才管理；
- 每项变更拥有独立快照；任一验证失败后停止后续操作。

完整协议见 [PROFILES](PROFILES.md)。

## 8. 安全与隐私

主要信任边界是本地文件系统、用户提供的来源和受版本约束的上游 CLI。

- 不使用 shell 字符串拼接，减少命令注入面。
- 不跟随越界软链接执行删除或恢复。
- 只向 registry 明确标记为 mutable 的根写入。
- 用户/全局移除会影响共享 source lock 条目，因此只选中部分已安装 Agent 时在启动子进程
  前拒绝；共享 canonical 物理目标同样要求选中其全部 Agent consumers。
- 备份失败、路径越界或目标冲突时 fail closed。
- 日志中的 URL 凭据、token 和敏感参数先脱敏再持久化。
- 产品本身不上传本地路径、Skill 元数据或使用情况。
- 上游依赖仍属于供应链边界；升级 `skills` 必须重新执行完整发布验证。

## 9. 已知边界

- 安装与更新没有内容 hash 或上游 commit 的强验证，结果可能是 `indeterminate`。
- 来源清单解析依赖 `skills@1.5.17` 的人类可读输出；固定版本降低但不能消除格式风险。
- 写锁只按 dataRoot 隔离；两个不同 dataRoot 指向同一 Skill 根时不提供互斥保证。
- 本地文件系统是支持边界；网络文件系统上的锁和原子 rename 不提供强一致性承诺。
- Profile apply 共用一个写租约，但尚未提供父批次的一键逆序恢复。
- macOS 缺少 Linux `/proc` process-start ID 时采用保守锁恢复策略。
- History/backup 没有自动清理策略。
- Windows 原生的路径与软链接权限尚未完成发布验收。
- JSON Inventory 当前由领域模型直接序列化，消费者应固定 Skills Console 版本并容忍新增字段。

## 10. 质量门禁

核心扫描、frontmatter、lock、命令构建/执行、操作验证、备份/恢复、Doctor、Profile 和 CLI 均由 Vitest 覆盖。自动化测试使用临时 HOME/XDG 与 fake process，不接触真实用户 Skill 目录。每次交付至少执行类型检查、测试、构建、tarball 清单检查和隔离安装冒烟测试。发布制品还必须证明 shrinkwrap 不含 `dev: true` 或根 `devDependencies`，直接运行依赖全部保留，普通项目依赖形态安装后不存在 TypeScript、Vitest 或 tsx。
