# Skills Console 0.5.1 产品交付说明

本文是 `0.5.1` 的产品能力合同：说明正式交付什么、如何运行、结果能证明到什么程度，以及
哪些能力不属于本版本。安装入口见 [README](../README.md)，技术实现见
[ARCHITECTURE](ARCHITECTURE.md)，Profile 协议见 [PROFILES](PROFILES.md)，生产运维和
发布见 [OPERATIONS](OPERATIONS.md)。

## 1. 产品定位

Skills Console 是面向多 Agent 开发环境的本地 Skill 控制平面，而不是 Skill 商店或云端
管理服务。它围绕四项任务交付价值：

1. 汇总项目级和用户级 Skill 的真实路径、作用域、Agent 归属、来源和可写性。
2. 通过固定版本的上游 CLI 执行受控安装、更新和移除，并在写入前解析和约束实际目标。
3. 用可纳入 Git 的 Profile 描述期望状态，区分可执行 drift 与被安全策略阻止的 drift。
4. 为写操作保存可审计证据，并只在不会覆盖后续修改时执行自动恢复。

产品本地运行，无账号、后台服务和产品遥测。本地文件系统是状态事实来源；外部命令退出
码只是执行信号，不会被直接解释为变更成功。

## 2. 正式交付形态

| 形态 | 入口 | 用途 | 写入能力 |
| --- | --- | --- | --- |
| 交互式 TUI | `skills-console` | 日常盘点、安装、更新、移除、Doctor、Profile 和 History | 用户确认后可写 |
| 只读 CLI | `inventory`、`profile diff/validate` | CI、脚本、诊断和 drift 门禁 | 只读 |
| Profile 导出 CLI | `profile export` | 生成可版本控制的期望状态 | 只写指定 Profile 文件 |
| npm tarball | `npm pack` 或 registry 下载 | 可审计、可转交的 Node.js 包 | 安装到 npm 目标位置 |

正式可执行入口是 npm 包中的 `skills-console` Node.js bin。项目由 TypeScript 编译为 Node.js
ESM，不需要也不发布平台相关的原生可执行文件。

tarball 不捆绑全部第三方依赖。全新环境安装仍需 npm registry、组织镜像或已预热 cache；
它不是一个自包含的离线安装器。

TUI 包含 Dashboard、Skills、Agents、Doctor、Profiles、History 六个页面。Skills、
Agents、Doctor、Profiles 和 History 在窄于 100 列时使用列表/详情主从交互，80×24 是
持续测试的最低终端尺寸。

## 3. 功能范围

### Inventory 与 Agent

- 识别 OpenAI Codex、Claude Code、Gemini CLI、Cursor、GitHub Copilot、OpenCode、
  Cline、Windsurf、Roo Code、Kiro CLI、Continue 和 Goose。
- 区分项目、用户、共享、系统和插件缓存根目录。
- 展示目录、symlink、realpath、来源、Agent consumers、诊断和 mutable/read-only 状态。
- 插件缓存中的 Skill 使用 `插件名:Skill 名` 作为 Inventory 身份，同时保留 manifest
  原始名称供 Profile 和底层操作使用；不同插件的同名 `index` 不再被误判为两个物理副本。
- 单个无权限、损坏 manifest、断链或无效 Skill 只产生诊断，不中断其他根扫描。
- 扫描根与安装目标是不同契约；额外发现的 legacy 路径不会被当作安装成功证据。

### 安装、更新与移除

- 运行随 npm 包安装的直接依赖 `skills@1.5.17`，不在运行时调用 `npx` 下载 `latest`。
- 安装流程为 `Source → Skills → Targets → Method → Review → Result`。
- 支持项目/用户作用域、copy/symlink 请求模式和多 Agent 目标；固定上游可能根据目标组合
  将请求模式归一化为实际有效模式，结果以验证信息为准。
- Update 不是无边界的“更新全部”。它只针对所选作用域内的 mutable 安装，从已扫描证据
  重建 source、完整 Agent 集合和可无损重放的模式；来源缺失、来源冲突、Agent 归属
  无法证明或物理拓扑不能由单一计划重现时在执行前拒绝。实际写入以固定来源重新执行
  受控 `add`，结果因缺少内容 revision/hash 证明而保持 `indeterminate`。
- 命令预览和实际执行来自同一个参数化计划，子进程使用 `shell: false`。
- 写入前解析精确 MutationFootprint；移除同时覆盖当前 canonical 路径和固定版本上游可能
  遗留的 legacy global 路径。
- 用户/全局作用域的局部移除若会保留同一 Skill 的其他 Agent 安装，将因上游会同时删除
  共享 source lock 条目而 fail closed；共享 canonical 物理目标也必须一次选中其全部
  Agent consumers，不能只移除其中一部分。
- Remove 即使收到上游退出码 `0`，只要 Snapshot 没有观察到任何目标变化，也会记录为
  no-op failure，而不会把“目标原本就不存在”伪装成一次成功变更。

产品结论分为：

| 状态 | 能证明的事实 |
| --- | --- |
| `verified` | 精确目标、有效拓扑和可用的归一化来源一致，或移除/内部修复得到强证明 |
| `indeterminate` | 目标存在，但来源、commit、内容 revision/hash 等证据不足 |
| `failed` | 命令、目标、模式、来源或复扫结果与计划冲突 |
| `blocked` | 写入前因来源、共享路径、恢复能力或只读边界不足而拒绝 |

其中 `verified`、`indeterminate` 和 `failed` 是写操作验证状态；`blocked` 是执行前拒绝，
不属于执行后的 verification status。`verified` 不承诺内容 commit/hash 与远端仓库一致；
本版本没有内容级供应链证明。

### Profile

- `skills-profile.json` schema v1 声明 Skill、来源、Agent、作用域、模式和 extra 策略。
- Profile 中的 source 是可重新执行和归一化比较的来源标识，不等于远端 commit 或内容版本
  已被固定；跨电脑使用应优先选择所有开发者均可访问的远程来源。
- Diff 区分 satisfied、missing、mode-mismatch、mode-unknown、source-mismatch、
  source-unknown 和 extra。
- `hasDrift` 同时覆盖 actionable 与 blocked；CI 可用退出码 `2` 表示存在任一种 drift。
- Apply 只在交互 TUI 中执行，默认不移除 extra、不管理用户作用域。
- 同一声明可将安全 Agent 与 blocked Agent 分开计划；一旦物理路径或 realpath 与 blocked
  目标重叠，整组写入 fail closed。
- Apply 在一个 dataRoot 写租约内顺序运行子操作；任一验证失败后停止后续步骤。

### Doctor

- 诊断来源、frontmatter、目录名、断链、权限、覆盖和受管上游问题。
- description 超限会显示实际字符数与 `1024` 上限；Dashboard 和 Doctor 同时显示
  local/upstream 归属、Skill 身份与路径，避免相同文案无法定位。
- 插件缓存诊断明确提示不要直接修改缓存，应更新或重装插件，仍存在时报告上游。
- 只有路径明确、可逆且仍与当前诊断一致的目录名修复可以自动执行。
- manual 和 managed-upstream 问题只提供原因与处理方向，不伪装成本地 auto-fix。

### History 与恢复

- 新写操作使用 Snapshot v2，保存 mutation target、before/after 文件树指纹、原始表示、
  backup payload 和 lockfile 状态。
- 自动恢复只面向 `finalized + safe + verified-v2` Snapshot。
- authoritative preflight 同时检查当前 post-state、backup fingerprint、路径边界和
  control-state revision/lastOperationId；后续受控操作即使产生相同字节也会因 ABA 被拒绝。
- 通过 preflight 后先创建 rescue snapshot，再在目标同目录内 staging/quarantine；提交
  中断时尝试自动回滚，失败则保留 rescue ID 与 quarantine 证据。
- Restore 产生独立落盘 History，不修改原操作记录的执行事实；当前 TUI 操作列表将成功
  Restore 投影为原操作的 `restored` 状态，不单独列出 Restore record。
- `0.4.x` 生成的 v1 Snapshot 仍可查看，但缺少可信 post-state，自动恢复永久禁用。

## 4. 实际实现映射

| 产品能力 | 实现位置 |
| --- | --- |
| Agent 与根目录合同 | `src/adapters/filesystem/agent-registry.ts` |
| 固定上游目标与 MutationFootprint | `src/adapters/skills-cli/target-resolver.ts` |
| Inventory 和来源读取 | `src/application/build-inventory.ts`、filesystem adapters |
| 插件 Inventory 身份 | `src/adapters/filesystem/skill-scanner.ts`、`build-inventory.ts` |
| 写操作与验证 | `src/application/skill-operations.ts` |
| 受控 Update 证据重建 | `src/application/update-planning.ts` |
| Snapshot/restore | `src/application/backup-manager.ts`、`restore-operation.ts` |
| 文件树证据 | `src/platform/filesystem-fingerprint.ts` |
| 私有持久化与写租约 | `src/platform/private-store.ts`、`write-lock.ts` |
| Profile diff/apply | `src/application/profile-diff.ts`、`profile-apply.ts` |
| TUI 与窄终端视图 | `src/ui/App.tsx`、`src/ui/view-model.ts` |
| 非交互 CLI | `src/cli-commands.ts` |
| 生产 shrinkwrap 生成 | `scripts/publish-shrinkwrap.mjs` |

Domain/application 层不依赖 Ink；外部 CLI、文件系统和进程行为集中在 adapter/platform
边界，可在临时 HOME/XDG 中测试。

## 5. 数据、隐私与并发边界

默认数据根为 `${XDG_DATA_HOME:-~/.local/share}/skills-console/`，包含 History、Snapshot、
control state 和临时写锁。目录与文件按当前用户私有权限创建；日志和命令在落盘前脱敏。

同一 dataRoot 最多有一个 writer。租约覆盖写前快照、子进程、after 指纹、验证和 History
终态，并通过 heartbeat、owner nonce、PID/process start、child registration 和 recovery
gate 处理异常退出。锁域是 dataRoot，而不是所有 Skill 根；两个不同 dataRoot 不能互相
保护。网络文件系统上的锁和原子 rename 不属于强一致性支持范围。

Linux/WSL 使用 `/proc` process-start ID 防止 PID reuse；macOS 无该信号时采用保守
fail-closed，不会仅凭 PID 猜测并回收仍可能有效的锁。

## 6. 支持与升级

- 支持 Node.js 22、24，npm 10 及以上。
- 发布支持 Linux、macOS 和 WSL；Windows 原生尚未验收。
- 所有直接运行依赖使用精确版本；源码提交完整 `package-lock.json`，打包生命周期临时生成
  只含生产依赖的 `npm-shrinkwrap.json`，并在打包后校验所有权后清理。
- npm 包不携带本地 History、backup、测试、日志、凭据或开发缓存。
- `0.5.0 → 0.5.1` 不需要数据迁移；History、Snapshot 和 Profile schema 均未改变。
- Profile schema 仍为 v1；未知 schema 会被拒绝，不做隐式升级。

## 7. 非目标与已知限制

- 不提供 Skill 商店、云同步、团队账号、策略服务或默认遥测。
- 不执行来源仓库中的任意脚本；来源预览依赖固定上游 CLI 的清单输出。
- 不证明远端 commit、签名或内容 hash；需要该保证时应由组织供应链策略补充。
- Profile apply 尚无父批次一键逆序恢复；每个已执行子操作有独立 Snapshot/History，
  但能否单项恢复仍取决于后续 operation revision 和路径冲突预检。
- History 与 backup 没有自动保留期限或空间治理。
- 不承诺不同自定义 dataRoot 之间的互斥，也不承诺网络文件系统强一致性。
