<h1 align="center">Skills Console</h1>

<p align="center">
  <strong>面向 Agent Skills 的本地优先控制平面。</strong>
</p>

<p align="center">
  通过一个终端发现、检查并安全管理本地 AI 开发工具中的 Skills。
</p>

<p align="center">
  <a href="https://github.com/CaoLiangqiang/skills-console/actions/workflows/ci.yml"><img alt="CI 状态" src="https://img.shields.io/github/actions/workflow/status/CaoLiangqiang/skills-console/ci.yml?branch=main&amp;style=flat-square&amp;label=CI"></a>
  <a href="https://www.npmjs.com/package/skills-console"><img alt="npm 版本" src="https://img.shields.io/npm/v/skills-console?style=flat-square&amp;logo=npm"></a>
  <a href="https://www.npmjs.com/package/skills-console"><img alt="Node.js 版本要求" src="https://img.shields.io/node/v/skills-console?style=flat-square&amp;logo=nodedotjs"></a>
  <a href="./LICENSE"><img alt="MIT 许可证" src="https://img.shields.io/badge/license-MIT-16A34A?style=flat-square"></a>
</p>

<p align="center">
  <a href="./README.md">English</a> ·
  <strong>简体中文</strong> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#文档导航">文档导航</a>
</p>

<p align="center">
  <img
    src="./docs/assets/readme-hero.svg"
    width="1200"
    alt="Skills Console 将本地 Agent Skills 汇集到一个安全的终端控制平面。"
  >
</p>

---

Skills Console 让本地 Skill 状态可见、变更可审查、恢复有证据。它把统一清单、引导式操作、可版本控制的 Profile、诊断和冲突安全恢复整合在一起，不需要托管后端、云端账号、后台服务或产品遥测。

> [!NOTE]
> Skills Console 是本地控制平面，不是 Skill 商店。本地文件系统是状态事实来源。所有会改变已安装 Skill 状态的操作都必须在 TUI 中显式确认；`profile export` 是唯一的非交互写操作，并且只写入用户指定的 Profile 文件。

## 产品预览

<p align="center">
  <img
    src="./docs/assets/readme-dashboard.svg"
    width="1200"
    alt="Skills Console Dashboard 展示演示 Skills、已检测 Agent、环境健康状态和六个功能页面。"
  >
</p>

<p align="center"><em>在一个终端界面中查看清单、健康状态、期望状态与操作历史。</em></p>

## 为什么使用 Skills Console？

| | |
| --- | --- |
| **看清真实状态**<br>按路径、作用域、来源、使用该 Skill 的 Agent、链接拓扑、有效性和可写性汇总 Skills。 | **在安全边界内变更**<br>审查命令意图和目标选择、显式确认，并在写入前校验实际文件变更范围。 |
| **恢复而不覆盖后续修改**<br>写入前保存快照，仅在当前状态仍与记录证据一致时允许恢复。 | **用 Profile 对齐环境**<br>为仓库和 CI 导出、校验并比较可审查的 `skills-profile.json`。 |

### 核心能力

- **Dashboard**、**Skills**、**Agents**、**Doctor**、**Profiles**、**History** 六页终端界面。
- 统一展示 12 类 Agent 的支持范围、检测状态与 Skill 清单。
- 通过随包安装的 `skills@1.5.17` 引导安装、更新和移除。
- Snapshot v2、执行后文件树指纹、跨进程写租约和冲突安全恢复。
- 可纳入版本控制的 Profile，支持 schema 校验、drift 检测和受保护的交互式应用。
- Inventory 与 Profile 工作流提供便于脚本处理的 JSON 输出。
- 零产品遥测；本地路径、历史记录和备份保留在本机。

## 支持的 Agent

| | | |
| --- | --- | --- |
| OpenAI Codex | Claude Code | Gemini CLI |
| Cursor | GitHub Copilot | OpenCode |
| Cline | Windsurf | Roo Code |
| Kiro CLI | Continue | Goose |

Skills Console 会报告全部 12 类受支持 Agent 的检测状态，并扫描本机实际检测到的 Agent Skill 根目录。Profile 声明仍可解析已知 Agent 的目标路径。Codex 系统 Skills 和插件缓存作为外部托管的只读来源展示。

## 快速开始

需要 **Node.js 22 或更高版本**以及 **npm 10 或更高版本**。

```bash
# 日常使用建议一次性全局安装
npm install --global skills-console
skills-console

# 或临时运行一次；首次运行仍需下载运行依赖
npx --yes --prefer-offline skills-console@latest
```

使用 `←` / `→` 或 `h` / `l` 切换页面，使用 `/` 搜索，使用 `q` 退出。每个会改变已安装 Skill 状态的工作流都会在真正执行前停留在 Review 步骤。

v0.5.1 的发布 shrinkwrap 只包含生产依赖，可显著缩短首次 `npx` 安装。已有的 v0.5.0 npx 缓存不会自动删除；可先用 `npm cache npx ls` 查看，再用 `npm cache npx rm <key>` 删除确认过的旧缓存。

<details>
<summary><strong>键盘操作参考</strong></summary>

| 按键 | 操作 |
| --- | --- |
| `←` / `→` 或 `h` / `l` | 切换页面 |
| `↑` / `↓` 或 `k` / `j` | 移动选择 |
| `Enter` / `Tab` | 在窄终端进入详情 |
| `Esc` | 从窄终端详情返回 |
| `/` | 搜索 Skills |
| `r` | 重新扫描 |
| `i` | 安装 Skill |
| `u` / `d` | 更新 / 移除当前 Skill |
| `f` | 执行符合条件的 Doctor 修复 |
| `p` | 导出或应用 Profile |
| `z` | 恢复符合条件的 History 操作 |
| `q` | 退出或关闭当前向导 |

</details>

## 产品导览

| 页面 | 用途 |
| --- | --- |
| **Dashboard** | 查看工作区、运行时、内置后端、清单健康状态和汇总数据 |
| **Skills** | 搜索安装并检查作用域、来源、路径、consumer 和可变性 |
| **Agents** | 检查 Agent 检测结果、Skill 根目录和归属边界 |
| **Doctor** | 理解诊断信息，只执行范围明确且可逆的修复 |
| **Profiles** | 导出期望状态、查看 drift，并以交互方式应用安全变更 |
| **History** | 审计操作证据，恢复符合条件的 Snapshot v2 记录 |

引导式安装流程为：

```text
来源 → Skills → 目标 → 模式 → 审查 → 结果
```

可选择项目级或用户级作用域、多 Agent 目标，并请求使用 `copy` 或 `symlink` 模式。固定后端可能根据目标拓扑将请求模式归一化为实际有效模式；结果页面只报告能够由文件系统证据证明的结论。

## 自动化与 Profiles

非交互 CLI 面向清单、校验和 drift 门禁：

```bash
# 文本或 JSON 清单
skills-console inventory
skills-console inventory --json

# 期望状态工作流
skills-console profile export [path] [--include-user] [--json]
skills-console profile validate [path]
skills-console profile diff [path] [--json]

skills-console --version
skills-console --help
```

未指定 Profile 路径时，CLI 命令使用当前工作目录中的 `./skills-profile.json`。`profile export` 会写入这个明确文件；安装、更新、移除、恢复、Doctor 修复和 Profile apply 仍然只能在 TUI 中交互执行。

```json
{
  "schemaVersion": 1,
  "name": "frontend-project",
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

Profile 默认只管理项目作用域并保留未声明 Skills。`profile diff` 在发现可执行或被安全策略阻止的 drift 时退出 `2`，适合用作 CI 门禁。完整语义见 [Profile 协议](./docs/PROFILES.md)和[可直接校验的示例](./examples/skills-profile.json)。

## 安全变更流程

<p align="center">
  <img
    src="./docs/assets/readme-workflow.svg"
    width="1200"
    alt="Skills Console 从扫描和审查开始，经过快照、执行、验证、历史记录，并只在无冲突时恢复的安全变更流程。"
  >
</p>

Skill 安装、更新和移除遵循下面的受保护证据链。Profile apply 会顺序执行同类 Skill 操作；符合条件的 Doctor 修复和恢复则使用各自专用的本地事务流程。

1. 生成包含精确来源、目标、作用域和请求模式的计划。
2. 展示脱敏后的命令意图和目标选择，等待用户显式确认。
3. 获取 dataRoot 写租约，解析并校验实际 MutationFootprint，然后创建 Snapshot v2。
4. 使用参数数组、`shell: false` 和内置 `skills@1.5.17` 后端执行已批准的 Skill 变更。
5. 重新扫描文件系统，记录 post-state 指纹和脱敏 History。
6. 将符合条件的 Snapshot v2 标记为恢复候选；用户请求恢复后，只有权威路径、backup、post-state 和 control-state 检查全部通过才提交变更。

所有直接运行依赖均使用精确版本。源码使用完整 `package-lock.json` 进行开发安装，`npm pack` 则确定性生成只含生产依赖的 `npm-shrinkwrap.json`，打包后自动清理临时文件。正式版本会对同一 tarball 完成构建、依赖检查和隔离冒烟测试，再通过 GitHub Actions OIDC 发布并生成 npm provenance；仓库不保存长期 npm 发布 token。

> [!IMPORTANT]
> 对 Install 而言，`verified` 证明目标、拓扑和归一化来源一致；Remove 和 Doctor 使用各自的状态证明。任何状态都**不证明**远端 commit、签名或内容 hash；在内容级证据可用前，成功 Update 的结果仍为 `indeterminate`。

## 系统架构

```mermaid
flowchart LR
  ROOTS["本地 Agent<br>Skill 根目录"] --> SCAN["文件系统<br>适配器"]
  SCAN --> INV["统一<br>Inventory"]
  INV --> TUI["Ink TUI"]
  INV --> CLI["Inventory /<br>Profile CLI"]

  TUI --> REVIEW["审查并<br>确认"]
  REVIEW --> LEASE["写租约"]
  LEASE --> SNAP["Snapshot v2"]
  SNAP --> BACKEND["内置<br>skills@1.5.17"]
  BACKEND --> VERIFY["复扫并<br>计算指纹"]
  VERIFY --> HISTORY["History"]

  HISTORY -. 仅符合条件 .-> RESTORE["冲突检查<br>恢复"]
  RESTORE -. 分阶段提交 .-> ROOTS
```

Skills Console 是使用 TypeScript 实现的 Node.js ESM 应用。Domain 和 application 规则不依赖 Ink；文件系统访问、进程执行、持久化和环境处理位于 adapter/platform 边界之后。项目没有服务端、数据库、守护进程或托管控制平面。

[架构说明](./docs/ARCHITECTURE.md)详细记录了组件映射、信任边界、失败语义和实现位置。

## 兼容性

| 环境 | 状态 |
| --- | --- |
| Linux | 正式支持 |
| macOS | 正式支持 |
| WSL | 正式支持 |
| Windows 原生 | 当前版本尚未验收 |
| Node.js 22 / 24 | CI 持续测试 |
| 交互使用 | 需要 TTY |
| CI 与脚本 | 提供非交互 Inventory 和 Profile CLI |

npm tarball 是可审计的 Node.js 包，不是包含全部第三方依赖的自包含离线安装器。全新安装仍需要 npm registry、组织镜像或已预热 cache。

## 文档导航

- [产品能力合同](./docs/PRODUCT.md)——正式能力、保证与限制
- [系统架构](./docs/ARCHITECTURE.md)——组件、边界与实现映射
- [Profile 协议](./docs/PROFILES.md)——schema 与期望状态语义
- [运维与发布](./docs/OPERATIONS.md)——生产安装、故障处理与发布流程
- [版本记录](./CHANGELOG.md)——版本历史与已知限制

## 本地开发

```bash
git clone https://github.com/CaoLiangqiang/skills-console.git
cd skills-console
npm ci
npm run dev
```

运行完整本地质量门禁：

```bash
npm run typecheck
npm test
npm run build
npm pack --dry-run
```

测试必须使用临时 HOME/XDG 目录和 fixture，不能修改开发者真实的 Skill 根目录。

## 参与贡献与安全报告

欢迎参与贡献。提交 Pull Request 前请阅读 [CONTRIBUTING.md](./CONTRIBUTING.md)。安全漏洞请按照 [SECURITY.md](./SECURITY.md) 私下报告，不要创建公开 Issue。

当前限制包括：没有内容 hash 或来源 commit 证明、没有 Profile 父批次一键恢复、没有 History 自动保留策略、写锁按 dataRoot 隔离，以及 Windows 原生尚未验收。完整边界以 [PRODUCT.md](./docs/PRODUCT.md) 为准。

## 许可证

Skills Console 使用 [MIT License](./LICENSE) 开源。
