# Skills Console

Skills Console 是一个本地优先的 Agent Skills 管理控制台。它用可视化 TUI 汇总当前用户和项目中的 Skills，通过固定版本的 [`skills`](https://github.com/vercel-labs/skills) CLI 执行安装、更新和移除，并为每次写操作保存可审计、可恢复的事务记录。

当前正式版本为 `0.4.0`，以 MIT License 开源，通过 GitHub 提供源码，并以公开 npm 包和可安装 tarball 交付。

## 产品形态

- 一个命令启动的六页 TUI：Dashboard、Skills、Agents、Doctor、Profiles、History。
- 一个面向自动化的只读 CLI：清单输出、Profile 导出、校验和 drift 检查。
- 一个本地事务层：写前快照、脱敏历史、执行后扫描验证和 History 恢复。
- 一个期望状态模型：用可版本控制的 `skills-profile.json` 描述项目需要的 Skills。
- 零产品遥测、无后台服务、无云端账号；本地文件系统是状态事实来源。

已内置识别 OpenAI Codex、Claude Code、Gemini CLI、Cursor、GitHub Copilot、OpenCode、Cline、Windsurf、Roo Code、Kiro CLI、Continue 和 Goose 的常见目录。只有已检测到的 Agent 目录会进入清单；Codex 系统 Skills 和插件缓存作为外部托管来源，只读展示。

## 环境要求

- Node.js `>=22`
- npm `>=10`
- 支持 Linux、macOS 和 WSL；Windows 原生环境尚未作为本版本发布平台验收
- 交互模式需要 TTY；非交互环境请使用 CLI 子命令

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
npm install --global ./skills-console-0.4.0.tgz
skills-console
```

包名、源码仓库、问题反馈地址和许可证均记录在 `package.json`。首次占用包名由维护者在认证终端完成；后续发布由带 OIDC 短期凭据的 GitHub Actions Trusted Publishing 工作流执行，不在仓库保存长期 npm token。

## TUI 操作

| 按键 | 操作 |
| --- | --- |
| `←` / `→` 或 `h` / `l` | 切换页面 |
| `↑` / `↓` 或 `k` / `j` | 移动选择 |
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

通用退出码：`0` 表示成功或期望状态已满足，`1` 表示命令、配置或运行错误，`2` 仅用于 `profile diff` 表示存在可执行 drift。

Profile 默认只管理当前项目作用域，不删除未声明 Skill。详细 schema 和安全语义见 [Profile 协议](docs/PROFILES.md)。

## 安全与恢复

- `skills@1.5.17` 是直接依赖；运行时使用已安装的精确版本，不临时下载 latest。
- 子进程使用参数数组和 `shell: false`，预览文本与执行计划来自同一对象。
- 工具不会运行 Skill 仓库内的脚本；来源预览只读取上游 CLI 返回的清单。
- 写操作前备份所有匹配的可变安装，备份失败则不继续。
- 恢复前校验目标位于记录的 Skill 根目录内；软链接目标丢失时恢复为普通目录。
- 命令、日志和来源中的凭据会脱敏；History 最多保留每次执行的最后 200 行输出。
- Doctor 只自动处理目标明确且可逆的目录名不一致；其余诊断保持只读。
- 更新操作目前只能确认 Skill 仍然存在，不能证明内容版本确实变化，因此会标记为 `indeterminate`。

运行数据保存在：

```text
${XDG_DATA_HOME:-~/.local/share}/skills-console/history/
${XDG_DATA_HOME:-~/.local/share}/skills-console/backups/
```

完整实现边界见 [架构说明](docs/ARCHITECTURE.md)，生产安装、验证、故障处理和发布步骤见 [运维与发布手册](docs/OPERATIONS.md)。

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
