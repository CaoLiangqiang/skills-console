# Skills Console

Skills Console 是一个本地优先的 Agent Skills 管理控制台。它用可视化 TUI 汇总当前用户和项目中的 Skills，通过固定版本的 [`skills`](https://github.com/vercel-labs/skills) CLI 执行安装、更新和移除，并为每次写操作保存可审计、可恢复的事务记录。

当前正式版本为 `0.5.0`，以 MIT License 开源，通过 GitHub 提供源码，并以公开 npm 包和可安装 tarball 交付。

## 产品形态

- 一个命令启动的六页 TUI：Dashboard、Skills、Agents、Doctor、Profiles、History。
- 一个面向自动化的非交互 CLI：Inventory、Profile 校验和 drift 检查只读；
  `profile export` 只写用户明确指定的 Profile 文件。
- 一个本地事务层：写前快照、脱敏历史、执行后扫描验证和 History 恢复。
- 一个期望状态模型：用可版本控制的 `skills-profile.json` 描述项目需要的 Skills。
- 零产品遥测、无后台服务、无云端账号；本地文件系统是状态事实来源。

已内置识别 OpenAI Codex、Claude Code、Gemini CLI、Cursor、GitHub Copilot、OpenCode、Cline、Windsurf、Roo Code、Kiro CLI、Continue 和 Goose 的常见目录。只有已检测到的 Agent 目录会进入清单；Codex 系统 Skills 和插件缓存作为外部托管来源，只读展示。

## 环境要求

- Node.js `>=22`
- npm `>=10`
- 支持 Linux、macOS 和 WSL；Windows 原生环境尚未作为本版本发布平台验收
- 交互模式需要 TTY；非交互环境请使用 CLI 子命令

Skills Console 的正式可执行入口是 npm 包提供的 `skills-console` Node.js bin；项目不要求
也不分发平台相关的独立原生可执行文件。

## 安装与运行

直接运行或全局安装公开 npm 包：

```bash
npx skills-console
npm install --global skills-console
skills-console
```

从源码运行：

```bash
npm ci
npm run dev
```

构建后运行：

```bash
npm run build
npm start
```

从发布 tarball 安装：

```bash
npm pack
npm install --global ./skills-console-0.5.0.tgz
skills-console
```

tarball 可以审计和转交，但不是包含全部第三方依赖的自包含离线包；在全新电脑安装仍需要
npm registry、组织镜像或已预热的 npm cache。包名、源码仓库、问题反馈地址和许可证均
记录在 `package.json`。正式发布由 GitHub Actions Trusted Publishing 使用 OIDC
短期凭据完成，仓库不保存长期 npm token。

## TUI 操作

| 按键 | 操作 |
| --- | --- |
| `←` / `→` 或 `h` / `l` | 切换页面 |
| `↑` / `↓` 或 `k` / `j` | 移动选择 |
| `Enter` / `Tab` | 在窄终端进入当前条目的详情 |
| `Esc` | 从窄终端详情返回列表 |
| `/` | 搜索 Skill |
| `r` | 重新扫描 |
| `i` | 安装 Skill |
| `u` / `d` | 更新 / 移除当前 Skill |
| `f` | 执行当前 Doctor 可逆修复 |
| `p` | 导出或应用 Profile |
| `z` | 恢复当前 History 操作 |
| `q` | 退出或关闭当前向导 |

安装向导先以只读方式列出来源中的 Skills，再选择 Skill、Agent、项目或用户作用域，以及 symlink 或 copy 模式。写操作会显示与实际执行同源的脱敏命令预览；用户确认后才会运行。

## 非交互 CLI

```bash
# 文本清单摘要或完整 JSON 清单
skills-console inventory
skills-console inventory --json
skills-console --json

# 导出项目期望状态；默认写入 ./skills-profile.json
skills-console profile export [path] [--include-user] [--json]

# 校验与比较期望状态
skills-console profile validate [path]
skills-console profile diff [path] [--json]

skills-console --version
skills-console --help
```

通用退出码：`0` 表示成功或期望状态已满足，`1` 表示命令、配置或运行错误，`2` 仅用于 `profile diff` 表示存在可执行或 blocked drift。

Profile 默认只管理当前项目作用域，不删除未声明 Skill。详细 schema 和安全语义见 [Profile 协议](docs/PROFILES.md)。

## 安全与恢复

- `skills@1.5.17` 是包内直接运行依赖；运行时执行随包安装的精确版本，不调用 `npx`
  下载 `latest`。
- 所有直接运行依赖使用精确版本，发布包携带 `npm-shrinkwrap.json` 固定传递依赖。
- 子进程使用参数数组和 `shell: false`，预览文本与执行计划来自同一对象。
- 工具不会运行 Skill 仓库内的脚本；来源预览只读取上游 CLI 返回的清单。
- 同一数据根的写操作由跨进程租约串行化；租约覆盖快照、实际变更、验证和 History 终态。
- Snapshot v2 在写前保存目标和锁文件的内容，在写后记录文件树指纹；备份失败或 post-state 无法证明时禁止自动恢复。
- 恢复会校验路径边界、备份指纹、当前 post-state 和 control-state revision；通过后先创建 rescue snapshot，再以 staging/quarantine 提交。
- Legacy v1 Snapshot 仅供审计，自动恢复永久禁用。
- Update 只复用当前 Inventory 能证明的唯一来源、完整 Agent 集合和可无损重放的模式；
  来源未知、冲突或物理拓扑无法由单一计划重现时拒绝执行，内容 revision/hash 无法独立
  证明时结果为 `indeterminate`。
- 用户/全局或共享 canonical 安装不能按 Agent 局部移除；若上游行为会连带影响未选中的
  Agent consumer 或共享 source lock，操作在写入前 fail closed。
- 命令、日志和来源中的凭据会脱敏；History 最多保留每次执行的最后 200 行输出。
- Doctor 只自动处理目标明确且可逆的目录名不一致；其余诊断保持只读。
- 安装会验证 pinned target footprint、有效拓扑和可用的归一化来源；缺少来源证据时为 `indeterminate`。内容 revision/hash 尚不验证，更新结果也保持 `indeterminate`。

运行数据保存在：

```text
${XDG_DATA_HOME:-~/.local/share}/skills-console/history/
${XDG_DATA_HOME:-~/.local/share}/skills-console/backups/
${XDG_DATA_HOME:-~/.local/share}/skills-console/state.json
```

正式交付的产品能力与边界见 [产品说明](docs/PRODUCT.md)，实现方式见
[架构说明](docs/ARCHITECTURE.md)，生产安装、验证、故障处理和发布步骤见
[运维与发布手册](docs/OPERATIONS.md)。

## 开发与验证

```bash
npm ci
npm run typecheck
npm test
npm run build
npm pack --dry-run
```

测试必须只使用临时 HOME/XDG 目录或 fixture，不得修改开发者真实的 Skills。版本变化记录见 [CHANGELOG](CHANGELOG.md)。

贡献流程见 [CONTRIBUTING](CONTRIBUTING.md)，安全漏洞请按 [SECURITY](SECURITY.md) 私下报告。本项目依据 [MIT License](LICENSE) 发布。
