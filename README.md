<h1 align="center">Skills Console</h1>

<p align="center">
  <strong>A local-first control plane for Agent Skills.</strong>
</p>

<p align="center">
  Discover, inspect, and safely manage Skills across your local AI development tools—from one terminal.
</p>

<p align="center">
  <a href="https://github.com/CaoLiangqiang/skills-console/actions/workflows/ci.yml"><img alt="CI status" src="https://img.shields.io/github/actions/workflow/status/CaoLiangqiang/skills-console/ci.yml?branch=main&amp;style=flat-square&amp;label=CI"></a>
  <a href="https://www.npmjs.com/package/skills-console"><img alt="npm version" src="https://img.shields.io/npm/v/skills-console?style=flat-square&amp;logo=npm"></a>
  <a href="https://www.npmjs.com/package/skills-console"><img alt="Node.js requirement" src="https://img.shields.io/node/v/skills-console?style=flat-square&amp;logo=nodedotjs"></a>
  <a href="./LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-16A34A?style=flat-square"></a>
</p>

<p align="center">
  <strong>English</strong> ·
  <a href="./README.zh-CN.md">简体中文</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#documentation">Documentation</a>
</p>

<p align="center">
  <img
    src="./docs/assets/readme-hero.svg"
    width="1200"
    alt="Skills Console brings local Agent Skills into one safe terminal control plane."
  >
</p>

---

Skills Console makes local Skill state visible, changes reviewable, and recovery evidence-based. It combines a unified inventory, guided operations, versionable Profiles, diagnostics, and conflict-aware restore—without a hosted backend, cloud account, background service, or product telemetry.

> [!NOTE]
> Skills Console is a local control plane, not a Skill marketplace. The local filesystem is the source of truth. Every operation that changes installed Skill state requires explicit confirmation in the TUI; `profile export` is the only non-interactive write and only writes the selected Profile file.

## Product preview

<p align="center">
  <img
    src="./docs/assets/readme-dashboard.svg"
    width="1200"
    alt="Skills Console dashboard showing demo Skills, detected Agents, environment health, and six navigation pages."
  >
</p>

<p align="center"><em>One terminal view for inventory, health, desired state, and operation history.</em></p>

## Why Skills Console?

| | |
| --- | --- |
| **See the real state**<br>Inventory Skills by path, scope, source, Agent consumers, link topology, validity, and writability. | **Change with guardrails**<br>Review the command intent and target selection, confirm explicitly, and validate the physical mutation footprint before writing. |
| **Recover without overwriting later work**<br>Snapshot before writes and restore only while current state still matches the recorded evidence. | **Align environments with Profiles**<br>Export, validate, and diff a reviewable `skills-profile.json` for repositories and CI. |

### Highlights

- Six-page terminal UI: **Dashboard**, **Skills**, **Agents**, **Doctor**, **Profiles**, and **History**.
- Detection and inventory reporting for 12 Agent ecosystems.
- Guided install, update, and removal through the bundled `skills@1.5.17` backend.
- Snapshot v2, post-state fingerprints, cross-process write leases, and conflict-aware restore.
- Version-control-friendly Profiles with schema validation, drift detection, and guarded interactive apply.
- Script-friendly JSON output for inventory and Profile workflows.
- Zero product telemetry; local paths, history, and backups stay on the machine.

## Supported Agents

| | | |
| --- | --- | --- |
| OpenAI Codex | Claude Code | Gemini CLI |
| Cursor | GitHub Copilot | OpenCode |
| Cline | Windsurf | Roo Code |
| Kiro CLI | Continue | Goose |

Skills Console reports detection status for all 12 supported Agents and scans Skill roots for those detected locally. Known targets can still be resolved for Profile declarations. Codex system Skills and plugin caches are surfaced as externally managed, read-only sources.

## Quick start

Requires **Node.js 22 or later** and **npm 10 or later**.

```bash
# Install once for regular use (recommended)
npm install --global skills-console
skills-console

# Or run once; the first run still downloads the runtime package
npx --yes --prefer-offline skills-console@latest
```

Use `←` / `→` or `h` / `l` to switch pages, `/` to search, and `q` to exit. Every workflow that changes installed Skill state stops at a review step before execution.

The v0.5.1 package shrinkwrap contains production dependencies only, substantially reducing a cold `npx` install. Existing v0.5.0 npx caches are not removed automatically; inspect them with `npm cache npx ls` and remove an identified stale key with `npm cache npx rm <key>`.

<details>
<summary><strong>Keyboard reference</strong></summary>

| Key | Action |
| --- | --- |
| `←` / `→` or `h` / `l` | Switch pages |
| `↑` / `↓` or `k` / `j` | Move selection |
| `Enter` / `Tab` | Open details in a narrow terminal |
| `Esc` | Return from narrow-terminal details |
| `/` | Search Skills |
| `r` | Rescan |
| `i` | Install a Skill |
| `u` / `d` | Update / remove the selected Skill |
| `f` | Run an eligible Doctor fix |
| `p` | Export or apply a Profile |
| `z` | Restore an eligible History operation |
| `q` | Quit or close the current wizard |

</details>

## Product tour

| Page | What it is for |
| --- | --- |
| **Dashboard** | Workspace, runtime, bundled backend, inventory health, and high-level counts |
| **Skills** | Search installations and inspect scope, source, paths, consumers, and mutability |
| **Agents** | Review Agent detection, Skill roots, and ownership boundaries |
| **Doctor** | Understand diagnostics and apply only narrowly scoped, reversible fixes |
| **Profiles** | Export desired state, inspect drift, and interactively apply safe changes |
| **History** | Audit operation evidence and restore eligible Snapshot v2 records |

The guided install flow is:

```text
Source → Skills → Targets → Method → Review → Result
```

Project or user scope, multiple Agents, and requested `copy` / `symlink` modes are supported. The effective mode may be normalized by the pinned backend when the target topology requires it; the result view reports what can actually be verified.

## Automation and Profiles

The non-interactive CLI is designed for inventory, validation, and drift gates:

```bash
# Human-readable or JSON inventory
skills-console inventory
skills-console inventory --json

# Desired-state workflows
skills-console profile export [path] [--include-user] [--json]
skills-console profile validate [path]
skills-console profile diff [path] [--json]

skills-console --version
skills-console --help
```

When no Profile path is provided, CLI commands use `./skills-profile.json` in the current working directory. `profile export` writes that explicit file; install, update, remove, restore, Doctor fixes, and Profile apply remain interactive TUI operations.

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

By default, Profiles manage project scope and preserve undeclared Skills. `profile diff` exits with code `2` when actionable or blocked drift exists, making it suitable for CI gates. See the [Profile protocol](./docs/PROFILES.md) and [validated example](./examples/skills-profile.json).

## Safe changes by design

<p align="center">
  <img
    src="./docs/assets/readme-workflow.svg"
    width="1200"
    alt="Skills Console safe change workflow from scan and review through snapshot, execution, verification, history, and conflict-checked restore."
  >
</p>

Skill install, update, and removal follow this guarded evidence pipeline. Profile apply sequences the same Skill operations; eligible Doctor fixes and restore use dedicated local transaction workflows.

1. Build a plan with the exact source, targets, scope, and requested mode.
2. Show the redacted command intent and target selection, then wait for explicit confirmation.
3. Acquire the data-root write lease, resolve and validate the physical mutation footprint, and create a Snapshot v2.
4. Execute the approved Skill mutation with the bundled `skills@1.5.17` backend using argument arrays and `shell: false`.
5. Rescan the filesystem, fingerprint the post-state, and write redacted History.
6. Mark eligible Snapshot v2 records as restore candidates; when restore is requested, commit it only after authoritative path, backup, post-state, and control-state checks pass.

Runtime dependencies are exact versions. The source tree uses a complete `package-lock.json` for development, while `npm pack` deterministically creates a production-only `npm-shrinkwrap.json` for consumers and cleans the temporary file afterward. Official releases are built, dependency-checked, smoke-tested from the exact tarball, and published through GitHub Actions OIDC with npm provenance; no long-lived npm publish token is stored in the repository.

> [!IMPORTANT]
> For install, `verified` proves target, topology, and normalized-source consistency. Remove and Doctor use operation-specific state proofs. No status proves a remote commit, signature, or content hash, and a successful update remains `indeterminate` until content-level evidence exists.

## Architecture

```mermaid
flowchart LR
  ROOTS["Local Agent<br>Skill roots"] --> SCAN["Filesystem<br>adapters"]
  SCAN --> INV["Unified<br>Inventory"]
  INV --> TUI["Ink TUI"]
  INV --> CLI["Inventory /<br>Profile CLI"]

  TUI --> REVIEW["Review &<br>confirm"]
  REVIEW --> LEASE["Write lease"]
  LEASE --> SNAP["Snapshot v2"]
  SNAP --> BACKEND["Bundled<br>skills@1.5.17"]
  BACKEND --> VERIFY["Rescan &<br>fingerprint"]
  VERIFY --> HISTORY["History"]

  HISTORY -. eligible only .-> RESTORE["Conflict-checked<br>restore"]
  RESTORE -. staged commit .-> ROOTS
```

Skills Console is a TypeScript Node.js ESM application. Domain and application rules are independent of Ink; filesystem access, process execution, persistence, and environment handling stay behind adapter and platform boundaries. There is no server, database, daemon, or hosted control plane.

Read the [architecture guide](./docs/ARCHITECTURE.md) for the component map, trust boundaries, failure semantics, and implementation references.

## Compatibility

| Environment | Status |
| --- | --- |
| Linux | Supported |
| macOS | Supported |
| WSL | Supported |
| Native Windows | Not validated for the current release |
| Node.js 22 / 24 | Continuously tested in CI |
| Interactive use | TTY required |
| CI and scripts | Non-interactive inventory and Profile CLI available |

The npm tarball is an auditable Node.js package, not a self-contained offline installer. A fresh installation still needs the npm registry, an organization mirror, or a prewarmed cache.

## Documentation

- [Product contract](./docs/PRODUCT.md) *(Chinese)* — delivered capabilities, guarantees, and limitations
- [Architecture](./docs/ARCHITECTURE.md) *(Chinese)* — components, boundaries, and implementation mapping
- [Profile protocol](./docs/PROFILES.md) *(Chinese)* — schema and desired-state semantics
- [Operations](./docs/OPERATIONS.md) *(Chinese)* — production installation, troubleshooting, and release process
- [Changelog](./CHANGELOG.md) — version history and known limitations

## Development

```bash
git clone https://github.com/CaoLiangqiang/skills-console.git
cd skills-console
npm ci
npm run dev
```

Run the complete local quality gate:

```bash
npm run typecheck
npm test
npm run build
npm pack --dry-run
```

Tests use temporary HOME/XDG directories and fixtures; they must never modify a developer's real Skill roots.

## Contributing and security

Contributions are welcome. Read [CONTRIBUTING.md](./CONTRIBUTING.md) before opening a pull request. Please report vulnerabilities privately using the process in [SECURITY.md](./SECURITY.md), not through a public issue.

Current limitations include no content-hash or source-commit proof, no batch-level one-click Profile rollback, no automatic History retention policy, data-root-scoped locking, and no validated native Windows support. The full contract is maintained in [PRODUCT.md](./docs/PRODUCT.md).

## License

Skills Console is available under the [MIT License](./LICENSE).
