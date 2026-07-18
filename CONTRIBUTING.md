# Contributing to Skills Console

感谢你帮助改进 Skills Console。提交变更即表示你有权贡献相关内容，并同意贡献按项目的 [MIT License](LICENSE) 发布。

正式产品边界见 [产品交付说明](docs/PRODUCT.md)，分层与安全不变量见
[架构说明](docs/ARCHITECTURE.md)。

## 开发环境

- Node.js 22 或 24
- npm 10 或更高版本；复现正式发布使用 `packageManager` 指定的 npm 11.16.0
- Linux、macOS 或 WSL

```bash
git clone https://github.com/CaoLiangqiang/skills-console.git
cd skills-console
npm ci
npm run dev
```

## 提交变更

1. 从 `main` 创建聚焦的分支。
2. 将业务规则放在 domain/application 层，避免与 Ink UI 耦合。
3. 为扫描、文件写入、外部命令或 Profile 语义变化增加测试。
4. 测试只使用临时 HOME/XDG 或 fixture，不得修改真实用户 Skills。
5. 提交前运行完整门禁：

```bash
npm run typecheck
npm test
npm run build
npm pack --dry-run
```

Pull request 应说明变更原因、用户影响、验证方式和残余限制。不要在公开 issue 中披露安全漏洞；请按照 [SECURITY.md](SECURITY.md) 私下报告。
