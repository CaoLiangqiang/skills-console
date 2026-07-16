# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) 的结构。正式发布版本采用语义化版本号。

## [0.4.0] - 2026-07-16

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
