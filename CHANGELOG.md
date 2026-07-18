# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) 的结构。正式发布版本采用语义化版本号。

## [0.5.1] - 2026-07-18

本补丁版本修复首次 `npx` 安装体积过大、插件同名 Skill 误报冲突，以及上游 manifest
诊断难以定位的问题。

### Changed

- 源码改为提交完整 `package-lock.json`；打包时确定性生成只含生产依赖的
  `npm-shrinkwrap.json`，打包后通过所有权与 hash 校验自动清理临时文件。
- Dashboard 和 Doctor 的诊断改为双行上下文，显示 local/upstream 归属、Skill 与路径；
  description 超限同时显示实际字符数和最大值。
- 插件缓存问题提供更新、重装和报告上游的处理建议，不再暗示直接编辑缓存。

### Fixed

- 移除发布 shrinkwrap 中 126 个开发依赖条目，避免 npx 安装 TypeScript、Vitest、Vite、
  Rolldown 及多平台开发二进制包。
- 插件缓存 Skill 使用 `插件名:Skill 名` 作为 Inventory 身份，修复
  `data-analytics:index` 与 `product-design:index` 被合并为 `codex:index` 并误报两个
  物理副本的问题。
- 保留原始 manifest `skillName` 用于 Profile、lock 和底层操作，避免展示命名空间进入
  上游 CLI 参数。

### Release safeguards

- CI 和 npm 发布工作流校验 tarball shrinkwrap 不含开发依赖、直接运行依赖完整，并以
  普通项目依赖形态安装同一制品完成 CLI、Inventory 和 Profile 冒烟测试。
- 安装树必须小于 100 MiB，且不得出现 `typescript`、`vitest` 或 `tsx`。

## [0.5.0] - 2026-07-18

本版本将 Skills Console 从可视化 Skill 清单升级为带明确写入边界、结果证据和冲突安全
恢复的本地控制平面。

### Added

- 为 12 类受支持 Agent 增加固定版本 `skills@1.5.17` 的显式 TargetResolver，区分扫描根、
  安装目标、实际 MutationFootprint 和 legacy cleanup 路径。
- 支持 `HOME`、`CODEX_HOME`、`CLAUDE_CONFIG_DIR`、`XDG_CONFIG_HOME` 和
  `XDG_STATE_HOME` 等运行环境覆盖。
- 增加 Snapshot v2：before/after 文件树指纹、原始表示、备份 payload 校验、项目/用户
  lockfile 覆盖、rescue snapshot 和独立 Restore History。
- 增加 dataRoot 跨进程写租约、heartbeat、PID reuse 防护、child registration、
  stale recovery gate 和 nonce-safe release。
- Skills、Agents、Doctor、Profiles、History 在 80×24 下使用可返回的主从视图，并共享
  可见动作与快捷键注册表。
- Profile diff 增加 actionable/blocked 分离、模式拓扑判断和物理 footprint 冲突保护。
- 直接运行依赖改为精确版本，并随发布包提供 `npm-shrinkwrap.json` 固定传递依赖。

### Changed

- 安装验证只在精确目标、有效模式和归一化来源证据成立时返回 `verified`；缺少来源或
  内容级证据时诚实返回 `indeterminate`。
- Legacy v1 Snapshot 继续可列出和审计，但由于没有可信 post-state，自动恢复永久禁用。
- History 操作列表明确区分 legacy、verified-v2、unavailable 和 restored；Restore
  另存独立审计记录，成功结果投影回原操作状态。
- Doctor 将本地可逆修复、人工处理和受管上游问题分开展示。

### Fixed

- 修复 Agent 未被扫描到时安装目标无法可靠解析、共享物理路径可能被 Profile 覆盖，以及
  环境覆盖未贯穿外部 CLI 与验证的问题。
- 修复后续操作将路径恢复成相同字节后，旧 Snapshot 因 ABA 被误判为可安全恢复的问题。
- 修复恢复提交的首次 rename 失败可能误删未移动目标，以及自动回滚失败时 quarantine
  证据可能被清理的问题。
- 修复 Update 在来源未知、来源冲突或 Agent 归属无法证明时仍可能生成宽泛计划的问题；
  现在只从现有安装证据重建固定来源、完整 Agent 集合和可无损重放的模式，非标准混合
  拓扑也会在执行前拒绝。
- 修复用户/全局或共享 canonical Skill 按 Agent 局部移除可能连带破坏其他 consumer 或
  共享 source lock 的问题；此类计划现在在启动上游进程前 fail closed。
- 修复上游静默返回 `0` 的空 Remove 被记为成功的问题；Snapshot 未观察到任何目标变化时
  现在明确记录为 no-op failure。
- 修复 macOS `/var` 与 `/private/var` 路径别名可能绕过 Profile blocked realPath 重叠
  检查的问题；物理路径比较现在解析现有节点或最近已存在父目录的 canonical realpath。
- 修复窄终端内容和 Footer 溢出、隐藏快捷键仍可触发，以及 History legacy 恢复入口不够
  明确的问题。

### Security

- 恢复前同时校验路径边界、当前 post-state、备份指纹和 control-state
  revision/lastOperationId；任一 target 冲突时零目标写入。
- Snapshot、History、state 和 lock owner 使用私有目录与原子文件替换；损坏或所有权异常
  时 fail closed。
- 写租约覆盖快照、实际文件变更、执行后指纹、验证和 History 终态。

### Known limitations

- 安装和更新仍不验证来源 commit 或内容 revision/hash。
- 写锁按 dataRoot 隔离；不同自定义 dataRoot 不能为同一 Skill 根提供互斥。
- Profile apply 为每个已执行子操作保存独立 Snapshot/History，但尚未提供父批次一键
  逆序恢复；单项恢复仍受后续操作和路径冲突检查。
- History/backup 尚无自动保留期限；网络文件系统不在锁和原子 rename 的强一致性范围。
- Linux、macOS 和 WSL 是发布支持范围；Windows 原生环境尚未验收。

## [0.4.0] - 2026-07-17

首个正式交付版本。

### Added

- 跨 Agent 本地 Skill 清单，覆盖用户、项目、共享、系统和 Codex 插件缓存根目录。
- Dashboard、Skills、Agents、Doctor、Profiles 和 History 六个 TUI 页面。
- 基于固定 `skills@1.5.17` 的来源预览、安装、更新和移除向导。
- 写前事务快照、脱敏操作历史、执行后重新扫描验证和恢复工作流。
- 目录名与 Skill 名不一致时的可逆 Doctor 修复。
- `skills-profile.json` 导出、校验、期望状态 diff 和受保护的顺序应用。
- 面向脚本的 inventory/profile CLI 与 JSON 输出。
- MIT License、公开 npm 发行元数据和开源贡献/安全策略。
- Node.js 22/24 CI 与基于 GitHub Actions OIDC 的 npm Trusted Publishing 工作流。

### Security

- 外部命令通过参数数组和 `shell: false` 执行。
- 增加凭据脱敏、受管根目录写保护、恢复路径边界校验和上游 no-op 检测。
- Codex 系统目录和插件缓存被标记为外部托管，只允许读取。

### Known limitations

- 更新后的验证只能确认安装仍存在，不能进行内容级版本证明。
- Windows 原生环境尚未进入正式支持矩阵。
