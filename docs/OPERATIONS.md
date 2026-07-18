# Skills Console 运维与发布手册

本文是 `0.5.1` 的安装、运行、恢复和版本发布 runbook。产品能力见
[PRODUCT](PRODUCT.md)，架构与安全边界见 [ARCHITECTURE](ARCHITECTURE.md)。

## 1. 交付基线

正式交付形态包括：

- Git 源码与完整开发用 `package-lock.json`；
- 经 `tsc` 生成的 Node.js ESM CLI/TUI；
- 由 `npm pack` 生成、可在隔离环境安装的 tarball；
- README、架构、Profile 协议、运维手册和 changelog；
- Vitest 自动化测试。

| 项目 | 发布基线 |
| --- | --- |
| 版本 | `0.5.1` |
| 运行时 | Node.js `>=22`、npm `>=10` |
| 发布工具链 | Node.js `24`、npm `11.16.0` |
| 固定写操作后端 | `skills@1.5.17` |

支持矩阵：Linux、macOS、WSL；Windows 原生未发布验收

项目以 MIT License 开源，通过公开 GitHub 仓库和 `skills-console` npm 包交付。`publishConfig` 固定为 public 并启用 provenance；长期发布使用 GitHub Actions OIDC，不保存 npm 写入 token。

## 2. 标准安装

生产或验收环境应从 lockfile 做确定性安装：

```bash
node --version
npm --version
npm ci
npm run build
node dist/cli.js --version
```

`npm ci` 使用随源码提交的完整 `package-lock.json`。普通用户运行已发布 CLI 可使用
npm 10 及以上；执行完整发布门禁的维护者应使用 `packageManager` 声明的 npm 11.16.0，
因为 `approve-scripts` 和发布清单验证依赖该工具链。

全局安装 tarball：

```bash
npm pack
npm install --global ./skills-console-0.5.1.tgz
skills-console --version
```

tarball 本身不捆绑全部第三方依赖；全新机器安装仍需要 npm registry、组织镜像或已预热
cache。需要隔离验收时，应在空临时 HOME/npm prefix 中从 tarball 安装，但允许 npm 获取
shrinkwrap 固定的依赖版本。

从 npm 安装：

```bash
npm install --global skills-console
npx --yes --prefer-offline skills-console@latest
```

日常使用建议全局安装一次；`npx` 的首次运行仍需下载包和运行依赖。v0.5.1 发布制品只携带
生产依赖 shrinkwrap，不再让 npx 安装 TypeScript、Vitest、Vite 等开发工具。升级前形成
的旧 npx 缓存不会自动清理，可先运行 `npm cache npx ls`，确认 key 后再运行
`npm cache npx info <key>` 和 `npm cache npx rm <key>`。

不要以 root 运行 TUI。相同 dataRoot 的写操作会自动串行化；不要用不同自定义 dataRoot
同时管理同一组 Skill 根，因为两个锁域之间无法互斥。

## 3. 上线冒烟检查

在目标用户身份、目标项目目录中依次执行：

```bash
skills-console --version
skills-console inventory
skills-console inventory --json
skills-console profile validate ./examples/skills-profile.json
```

交互环境再启动 `skills-console`，确认：

1. 六个页面可导航，项目根和 OS/WSL 识别正确。
2. Dashboard 显示随包后端 `skills@1.5.17`，而不是把系统 `npx` 可用性当作写入后端。
3. Inventory 数量与已知 Agent 目录相符；单个损坏 Skill 只形成诊断，不导致退出。
4. 安装来源预览可以取消且不产生目标文件。
5. 使用测试 Skill 完成一次安装、移除和 History 恢复。
6. Update Review 只使用当前安装能证明的唯一来源、完整 Agent 集合和可无损重放模式；
   来源未知、冲突或拓扑不能由单一计划重现时不出现可执行计划。
7. 用户/全局或共享 canonical 安装按 Agent 局部移除时，在任何文件变更前得到明确的
   fail-closed 提示；完整 consumer 集合仍可进入 Review。
8. 删除不存在的目标必须报告 no-op failure；更新成功后若显示 `indeterminate`，按已知
   限制处理，不将其误报为强验证成功。

真实写操作验收应使用专门测试 HOME 或可丢弃项目，不能以维护者日常 Skill 目录作为测试夹具。

## 4. 自动化与退出码

推荐 CI 使用：

```bash
skills-console inventory --json
skills-console profile validate skills-profile.json
skills-console profile diff skills-profile.json --json
```

退出码：

| 代码 | 含义 |
| --- | --- |
| `0` | 成功，或 Profile 已满足 |
| `1` | 命令、配置或运行错误 |
| `2` | `profile diff` 发现可执行或 blocked drift |

代码 `2` 是状态信号而非运行故障。CI 可将其用于提示或阻断，是否自动 apply 由项目自己的变更策略决定；本版本不提供非交互 apply 命令。

## 5. 数据、备份与恢复

数据根：

```text
${XDG_DATA_HOME:-~/.local/share}/skills-console/
```

`history/` 保存操作与独立恢复记录，`backups/` 保存 Snapshot v2 manifest、原始内容和
rescue snapshot，`state.json` 保存路径 revision。恢复优先通过 TUI 的 History 页面选择
带 `verified-v2` 标记的记录并按 `z`；legacy v1 记录只读，不能自动恢复。
当前 TUI 不单列 schema-v2 Restore、malformed 或 future-schema record；需要完整审计时
读取私有数据根中的 JSON，不要把“列表未显示”解释为记录不存在。

运维规则：

- 将数据根视为可能包含本地路径和 Skill 内容的敏感数据。
- 不单独删除仍有 History 引用的 snapshot。
- 执行容量清理前备份整个数据根，并确认对应变更已不再需要恢复。
- 若历史 manifest 损坏，不要手工猜测并覆盖 Skill；先复制整个数据根，再从 v2
  `snapshot.json` 审计 `allowedRoots`、`targets`、before/after fingerprint 和 restore
  representation。
- `RESTORE_CONFLICT` 表示当前内容或后续受控操作已改变目标；不要修改 manifest 或
  `state.json` 绕过检查。
- `RESTORE_COMMIT_FAILED` 且 `rollbackComplete: false` 时，保留数据根和目标父目录中的
  quarantine，依据错误中的 rescue snapshot ID 人工审计后再处理。

## 6. 故障处理

### 清单出现错误

先运行 `skills-console inventory --json`，按 diagnostics 中的 `path` 和 `code` 定位。无权限、无效 frontmatter 或断链不会阻塞其他根扫描。Doctor 只对目录名不一致提供自动修复；其他问题应在来源或 Agent 目录中人工处理。

Codex 插件缓存使用 `插件名:Skill 名` 作为 Inventory 身份；例如
`data-analytics:index` 与 `product-design:index` 是两个合法且独立的 Skill。插件缓存中
description 超过 1024 字符属于上游 manifest 问题：不要直接编辑 cache，先更新或重装
插件，仍存在时带上 Doctor 显示的 Skill、实际长度和路径报告上游。

### 外部命令退出 0 但状态未变化

Skills Console 会识别已知 no-op 文本并判为失败，再复扫文件系统。检查 History 的脱敏日志、所选作用域和 Agent；不要只依赖上游退出码。

### 更新显示 indeterminate

这表示更新命令成功且 Skill 仍存在，但没有内容级证据证明版本变化。需要强保证时，在操作前后人工比较来源 commit、lock 元数据或目录 hash。

### 写操作中断或失败

不要立即重复批量操作。先刷新 Inventory，查看最新 History、snapshot phase 和
verification messages。只有 History 显示 `verified-v2` 时才执行自动恢复；出现
conflict、incomplete、legacy 或 unavailable 时保持现场并人工审计。

### TUI 无法启动

确认当前 stdout 是 TTY、Node 版本满足要求，并使用 `skills-console inventory` 验证非交互路径。无 TTY 的 CI/管道应只使用 CLI 子命令。

## 7. 版本发布质量门禁

每个版本必须在干净 checkout 中执行：

```bash
npm ci
npm run typecheck
npm test
npm run build
node dist/cli.js --version
node dist/cli.js inventory --json
node dist/cli.js profile validate examples/skills-profile.json
npm pack --dry-run
npm audit --omit=dev
npm approve-scripts --allow-scripts-pending
```

检查要求：

- `package.json`、lockfile、CLI 输出和 changelog 版本一致。
- 测试与类型检查零失败。
- tarball 只包含 `dist/`、`docs/`、`examples/`、中英文 README、CHANGELOG、
  CONTRIBUTING、SECURITY、LICENSE、生产用 `npm-shrinkwrap.json`、发布辅助脚本和必要
  package metadata。
- 源码 `package-lock.json` 必须包含完整开发树；tarball 的 `npm-shrinkwrap.json` 不得
  包含根 `devDependencies` 或任何 `dev: true` entry，且必须保留每个直接运行依赖。
- tarball 不包含测试 fixture、coverage、日志、凭据、`.env`、本地 History 或 backup。
- 将 tarball 以普通项目依赖形态安装到空临时目录，验证 `--version`、inventory 和
  Profile validate，并确认安装树不含 `typescript`、`vitest`、`tsx`。
- Linux、macOS、WSL 至少各完成一次真实安装、更新、移除和恢复验收后，才能宣称完整平台发布。
- 依赖审计结果必须记录；无法在线审计时明确标记为尚未完成，而不是默认为通过。
- `allowScripts` 只批准经过审查的精确依赖版本；pending 列表必须为空。
- 完成 tarball 清单和隔离安装验证后，删除工作区中的 `.tgz` 与可重新生成的 `dist/`；
  不提交本地 `node_modules/`、npm cache 或 smoke-test HOME。

## 8. Git/GitHub 发布流程

npm Trusted Publishing 已与 `.github/workflows/publish.yml` 绑定。后续版本不从维护者电脑
执行 `npm publish`，也不保存长期 npm 写 token；只有合并后的匹配 tag 能通过 GitHub
Actions OIDC 发布并生成 provenance。

1. 从受保护的默认分支创建发布准备分支。
2. 更新版本、CHANGELOG 和与行为相关的文档。
3. 执行第 7 节全部质量门禁并保存结果。
4. 只提交本次发布范围内的文件，使用简短、可审计的提交说明。
5. 推送发布分支到所有已配置、可写的远程仓库。
6. 针对主托管仓库创建 draft PR，正文包含产品形态、实现、安全边界、验证结果和残余限制。
7. CI 在 Node.js 22/24 上通过后将 PR 标记为 ready 并合并。
8. 创建与 `package.json` 完全一致的 `v<version>` tag；tag 触发 `publish.yml`，使用 OIDC 发布 npm 包。
9. 在 GitHub 创建 Release，并验证 npm 页面、provenance 和全新环境安装。

如果没有远程、没有可用认证、默认分支不存在或无法确定仓库可见性，应停止外部发布并请求所有者补齐信息，不擅自创建公开仓库。
