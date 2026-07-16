# Skills Console 运维与发布手册

本文是 `0.4.0` 的安装、运行、恢复和版本发布 runbook。架构与安全边界见 [ARCHITECTURE](ARCHITECTURE.md)。

## 1. 交付基线

正式交付形态包括：

- Git 源码与 lockfile；
- 经 `tsc` 生成的 Node.js ESM CLI/TUI；
- 由 `npm pack` 生成、可在隔离环境安装的 tarball；
- README、架构、Profile 协议、运维手册和 changelog；
- Vitest 自动化测试。

| 项目 | 发布基线 |
| --- | --- |
| 版本 | `0.4.0` |
| 运行时 | Node.js `>=22`、npm `>=10` |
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

全局安装 tarball：

```bash
npm pack
npm install --global ./skills-console-0.4.0.tgz
skills-console --version
```

从 npm 安装：

```bash
npx skills-console
npm install --global skills-console
```

不要以 root 运行 TUI，也不要让多个 Skills Console 进程并发修改同一 HOME/XDG 数据根。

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
2. Inventory 数量与已知 Agent 目录相符；单个损坏 Skill 只形成诊断，不导致退出。
3. 安装来源预览可以取消且不产生目标文件。
4. 使用测试 Skill 完成一次安装、移除和 History 恢复。
5. 更新成功后若显示 `indeterminate`，按已知限制处理，不将其误报为强验证成功。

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
| `2` | `profile diff` 发现可执行 drift |

代码 `2` 是状态信号而非运行故障。CI 可将其用于提示或阻断，是否自动 apply 由项目自己的变更策略决定；本版本不提供非交互 apply 命令。

## 5. 数据、备份与恢复

数据根：

```text
${XDG_DATA_HOME:-~/.local/share}/skills-console/
```

`history/` 保存操作元数据，`backups/` 保存恢复内容。二者通过 operation/snapshot ID 关联。恢复优先通过 TUI 的 History 页面选择记录并按 `z`，确认预览后执行。

运维规则：

- 将数据根视为可能包含本地路径和 Skill 内容的敏感数据。
- 不单独删除仍有 History 引用的 snapshot。
- 执行容量清理前备份整个数据根，并确认对应变更已不再需要恢复。
- 若历史 manifest 损坏，不要手工猜测并覆盖 Skill；先复制数据根，再从 `snapshot.json` 审计 `allowedRoots`、`entries` 和 `createdPaths`。
- 恢复结果报告 symlink fallback 时，目标已作为普通目录恢复，需要人工决定是否重建链接。

## 6. 故障处理

### 清单出现错误

先运行 `skills-console inventory --json`，按 diagnostics 中的 `path` 和 `code` 定位。无权限、无效 frontmatter 或断链不会阻塞其他根扫描。Doctor 只对目录名不一致提供自动修复；其他问题应在来源或 Agent 目录中人工处理。

### 外部命令退出 0 但状态未变化

Skills Console 会识别已知 no-op 文本并判为失败，再复扫文件系统。检查 History 的脱敏日志、所选作用域和 Agent；不要只依赖上游退出码。

### 更新显示 indeterminate

这表示更新命令成功且 Skill 仍存在，但没有内容级证据证明版本变化。需要强保证时，在操作前后人工比较来源 commit、lock 元数据或目录 hash。

### 写操作中断或失败

不要立即重复批量操作。先刷新 Inventory，查看最新 History 和 verification messages；如状态不符合预期，从 History 恢复该事务，然后逐项重试。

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
- tarball 只包含 `dist/`、`docs/`、`examples/`、README、CHANGELOG、LICENSE 和必要 package metadata。
- tarball 不包含测试 fixture、coverage、日志、凭据、`.env`、本地 History 或 backup。
- 将 tarball 安装到空临时目录，验证 `--version`、inventory 和 Profile validate。
- Linux、macOS、WSL 至少各完成一次真实安装、更新、移除和恢复验收后，才能宣称完整平台发布。
- 依赖审计结果必须记录；无法在线审计时明确标记为尚未完成，而不是默认为通过。
- `allowScripts` 只批准经过审查的精确依赖版本；pending 列表必须为空。

## 8. 首次 npm 发布与可信发布绑定

首次占用包名需要维护者在可信终端登录 npm，并启用 2FA：

```bash
npm login
npm whoami
npm publish --provenance=false
```

首次发布尚未建立 OIDC 信任关系，因此必须显式关闭 provenance；这是一次性 bootstrap 例外。不要为此创建长期 automation token。

首次发布成功且 `publish.yml` 已位于默认分支后，建立 GitHub Actions OIDC 信任关系：

```bash
npm trust github skills-console \
  --file publish.yml \
  --repo CaoLiangqiang/skills-console \
  --allow-publish \
  --yes
npm trust list skills-console
```

完成绑定后不再从本地发布，也不创建或保存长期 npm 写 token。后续版本只能由 tag 触发 `publish.yml`，并使用 `package.json` 中默认启用的 provenance。仓库必须保持 public，repository URL 必须与可信发布仓库一致。

## 9. Git/GitHub 发布流程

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
