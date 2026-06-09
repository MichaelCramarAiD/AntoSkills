# antoskill — Implementation Plan

An **MCP server** that auto-recommends and installs high-quality, project-matched
**Agent Skills** into both **Claude Code** (`.claude/skills/`) and **Codex** (`.agents/skills/`),
with human-in-the-loop confirmation.

---

## Confirmed design decisions (from our discussion)

1. **Form factor: MCP server (stdio).** Read-only tools are safe to auto-approve;
   write tools are gated by the agent's tool-approval prompt — that prompt *is* the
   "confirm" step. Both Claude Code and Codex speak MCP, so one server serves both.
2. **Index: aggregate existing skill repos + self-scoring.** A static, git-hosted JSON
   index of *pointers* (not content). Quality signals refreshed by a cron job (stretch).
3. **Storage: pnpm-style global content-addressed store + `skills.lock` + regenerated links.**
   Commit only the lockfile; links/store are rebuilt by `sync`.
4. **Supply chain: live upstream fetch.** Discovery shows the *latest*; **install pins to an
   immutable commit SHA + content hash**. `sync` re-fetches the pinned SHA (store doubles as
   an offline-resilience layer if upstream disappears). Getting newer is an explicit
   `update_skill` → re-scan → re-confirm.
5. **Security: mandatory static scan** of every skill (especially `scripts/`), surfaced at the
   install approval. Source **allowlist**: the model can only pick `id`s from the index —
   never arbitrary URLs.

## Environment (detected)

- **Windows 11** (build 22631), PowerShell. cwd `D:\Desktop\project\antoskill` (greenfield —
  only `.claude/settings.local.json` present).
- node, npm, pnpm, git all installed.
- → Code must be cross-platform; **directory junctions** are the primary link type on Windows
  (`fs.symlink(target, link, 'junction')` needs no admin), with a **copy** fallback.

## Tech stack

- **TypeScript**, Node ≥ 20, ESM (`"type": "module"`).
- **MCP SDK: `@modelcontextprotocol/sdk` v1 (stable).** (`main` on GitHub is a v2 pre-alpha
  `@modelcontextprotocol/server` — we avoid it.) Uses `McpServer` + `StdioServerTransport`;
  exact import subpaths verified at build time.
- **zod** for tool input/output schemas.
- **Fetch via GitHub API** (no git spawning): resolve `ref → commit SHA`, read the Git Trees
  API at that SHA, fetch only the skill subpath's blobs (base64). Blobs cached by blob-SHA in
  the store (content-addressed dedup). Optional `GITHUB_TOKEN` for rate limits.
- **Scanner**: heuristic/pattern-based (MVP), not AST.
- **Test**: vitest.

## Package name / license

- Package name: **`antoskill`** (matches the folder; rename trivially if you prefer a scope).
- License: **MIT**. I'll `git init` the repo as part of scaffolding.

---

## Repo layout (single package, modular — extract to workspaces later)

```
antoskill/
├─ package.json            # ESM, bin → dist/index.js, scripts, deps
├─ tsconfig.json
├─ README.md               # what it is, how to register in Claude Code & Codex, safety model
├─ LICENSE                 # MIT
├─ .gitignore
├─ src/
│  ├─ index.ts             # MCP entry (bin): build McpServer, register tools, stdio connect
│  ├─ mcp/
│  │  ├─ schemas.ts        # zod input/output schemas per tool
│  │  └─ tools.ts          # thin registerTool wiring → calls core
│  ├─ core/                # PURE library, no MCP dependency (reusable for a future CLI)
│  │  ├─ types.ts
│  │  ├─ detect.ts         # project fingerprint
│  │  ├─ registry.ts       # load static index + scoring
│  │  ├─ resolve.ts        # ref→SHA, fetch file tree/blobs at SHA
│  │  ├─ scan.ts           # static safety scan + risk report
│  │  ├─ store.ts          # content-addressed store (~/.antoskill/store)
│  │  ├─ link.ts           # junction / symlink / copy into target dirs
│  │  ├─ lock.ts           # skills.lock read/write/verify
│  │  ├─ targets.ts        # detect .claude vs .agents, path config
│  │  └─ install.ts        # orchestrate resolve→fetch→scan→store→link→lock (+remove/sync/update)
│  └─ util/
│     ├─ gh.ts             # GitHub API client (token, rate-limit handling)
│     └─ paths.ts          # cross-platform paths, home dir, project root
├─ index/
│  └─ skills.json          # seed index (pointers + signals) for MVP
├─ scripts/
│  └─ refresh-index.ts     # signal crawler for the index (stretch; run via GH Action)
└─ test/
   ├─ detect.test.ts
   ├─ scan.test.ts
   ├─ lock.test.ts
   ├─ link.test.ts
   └─ registry.test.ts
```

The seed index ships in-repo for the MVP; `registry.ts` prefers a remote index URL
(`ANTOSKILL_INDEX_URL`) and falls back to the bundled seed. The index graduates to its own
repo + cron later.

---

## MCP tool contracts (the heart of the design)

All inputs/outputs are zod-validated. **Read-only** tools are safe to auto-approve;
**write** tools are the gated confirmation points.

### Read-only

- **`detect_project`** — `{ projectRoot? }` →
  `{ root, languages[], frameworks[], packageManagers[], signals, fingerprint[] }`
- **`recommend_skills`** — `{ projectRoot?, limit=10, includeInstalled=false }` →
  ranked `candidates[]`, each `{ id, name, description, sourceRepo, refSeen, latestSha, tags[],
  score, qualitySignals{stars,lastCommit,hasTests,verified}, whyMatched[], alreadyInstalled }`.
- **`preview_skill`** — `{ id, ref? }` → resolves SHA, fetches tree, scans →
  `{ id, sha, files[], skillMd, scripts[], scan:{riskScore, redFlags[], summary} }`.
- **`list_installed`** — `{ projectRoot? }` →
  `{ installed[], lockfilePath }`.
- **`doctor`** — `{ projectRoot? }` →
  `{ targetsDetected[], storePath, lockStatus, brokenLinks[], driftFromLock[] }`.

### Write (gated = the confirm step)

- **`install_skills`** — `{ projectRoot?, skills:[{id, ref?}], targets?=auto,
  linkMode?="auto", acknowledgeRisk?=false }`.
  Per skill: resolve→SHA, fetch, **scan**. If `riskScore ≥ threshold` and `!acknowledgeRisk`
  → **refuse** and return the red-flag report (forces a second, informed approval). Otherwise:
  write to store by SHA, create links into each target's skills dir, pin `sha + hash + source +
  targets` in `skills.lock`. **Only accepts `id`s present in the index — never raw URLs.**
- **`remove_skill`** — `{ projectRoot?, id }` → remove links, update lock, GC unreferenced store.
- **`sync`** — `{ projectRoot?, linkMode?, verify=true }` → read lock, ensure each pinned SHA is
  in store (fetch if missing; use store if upstream gone), verify hash, (re)create links.
  Reproducible for teammates/CI; offline-capable when the store is warm.
- **`update_skill`** — `{ projectRoot?, id, toRef="latest" }` → resolve newer SHA, fetch,
  **re-scan**, refuse on new high risk unless acknowledged, update lock to the new SHA.

With MCP, "半自动 + 确认" = the agent surfaces `recommend`/`preview` to you, plus the
tool-approval prompt on the write tools, plus `install`'s refuse-on-risk second gate.

---

## Data formats

### `skills.lock` (committed to git)

```json
{
  "lockfileVersion": 1,
  "skills": {
    "<id>": {
      "source": { "type": "github", "repo": "owner/name", "path": "skills/foo",
                  "ref": "v1.2.0", "sha": "<commit-sha>" },
      "integrity": "sha256-<dir-hash>",
      "targets": ["claude", "codex"],
      "linkType": "junction|symlink|copy",
      "installedAt": "<iso>"
    }
  }
}
```

### Store

`~/.antoskill/store/<sha256-of-dir>/…` — one physical copy per skill version, shared across
projects, content-addressed (integrity + dedup + offline resilience). Never committed.

### Links (cross-platform)

`<proj>/.claude/skills/<name>` and `<proj>/.agents/skills/<name>` → store dir.
- macOS/Linux: `fs.symlink(target, link, 'dir')`.
- **Windows: `fs.symlink(absTarget, link, 'junction')`** — no admin, directories only, perfect.
- Fallback on EPERM/cross-volume: **copy** (recorded as `linkType:copy`; `sync` re-copies on update).
- antoskill only manages dirs it created (tracked in lock) and never touches hand-written skills.
  A scoped `.gitignore` for managed link names is generated so links stay out of git.

---

## Scanner (MVP, heuristic) — the compensating control for live fetch

Flags, with severity, over fetched files:
- **exec payload**: `scripts/` containing shell/python/js
- **network**: `curl`/`wget`/`fetch`/`http(s)`, especially piped to `sh`
- **shell-out**: `child_process`/`subprocess`/`os.system`/`Invoke-Expression`/`eval`
- **secrets/env**: `process.env`, `~/.aws`, token patterns
- **install hooks**: `postinstall`, `pip install`, `npm i` inside scripts
- **obfuscation**: base64/hex blobs, very long single lines
- **broad perms**: `allowed-tools: ["*"]` / unrestricted Bash

Produces `riskScore (0–100)` + red flags with file + evidence. `riskScore ≥ ~40` makes
`install_skills` refuse unless `acknowledgeRisk:true`. Heuristic informs the human gate; it
does not replace it.

## Project detection (MVP signals → fingerprint tags)

- JS/TS: `package.json` deps → react, next, vue, svelte, vitest, jest, playwright, express,
  nest, prisma, tailwind…
- Python: `requirements.txt`/`pyproject.toml` → django, flask, fastapi, pytest, pandas…
- Go `go.mod`, Rust `Cargo.toml`, Ruby `Gemfile`, PHP `composer.json`, Java `pom.xml`/gradle.
- Infra: `Dockerfile`, k8s yaml, `*.tf`, `.github/workflows`.

## Scoring

`score = w₁·tagMatchRatio + w₂·norm(stars) + w₃·recency(lastCommit) + w₄·hasTests + w₅·verified`
(tunable weights). Returns `whyMatched` (which tags matched).

---

## Build order

1. **Scaffold** — `package.json` (ESM, bin, deps: `@modelcontextprotocol/sdk`, `zod`; dev:
   `typescript`, `tsx`, `vitest`, `@types/node`), `tsconfig.json`, `.gitignore`, `LICENSE` (MIT),
   `README` skeleton; `git init`.
2. **Core foundations** — `types.ts`, `util/paths.ts`, `util/gh.ts`.
3. **detect.ts** + test.
4. **registry.ts** (seed index + load + scoring) + test.
5. **resolve.ts** (ref→SHA, tree/blob fetch) + **scan.ts** + tests.
6. **store.ts** + **link.ts** (junction!) + **lock.ts** + tests.
7. **install.ts** orchestration (+ remove / sync / update) + tests.
8. **MCP layer** — `mcp/schemas.ts`, `mcp/tools.ts`, `index.ts` (wire `McpServer` + stdio).
9. **README** — registering in Claude Code (`claude mcp add` / `.mcp.json`) and Codex
   (`~/.codex/config.toml [mcp_servers]`); safety model; usage flow.
10. **Smoke test** — run server against a temp sample project; verify junction links + lockfile
    on Windows.

## How users wire it up (documented in README)

- **Claude Code:** `claude mcp add antoskill -- npx -y antoskill`
- **Codex:** add to `~/.codex/config.toml`:
  ```toml
  [mcp_servers.antoskill]
  command = "npx"
  args = ["-y", "antoskill"]
  ```
- Then: ask the agent "recommend skills for this project" → it calls `recommend_skills` → you
  pick → it calls `install_skills` (you approve) → skills land in `.claude/skills/` + `.agents/skills/`.

## Testing

- Unit (GitHub API mocked, no network): detect (fixture `package.json`), scan (malicious
  fixtures), lock (round-trip), registry scoring, link (create junction in a temp dir, assert it
  resolves — must pass on Windows).
- Smoke (opt-in, one live call): temp project + local index → full install → assert store + links
  + lock.

## Deferred (noted, not blocking MVP)

- Hosted index + cron signal crawler (MVP bundles a seed + optional remote URL).
- Signed index / publisher verification.
- CLI wrapper (free later via the pure core).
- AST-based scanner.

## Risks / tradeoffs

- **Live fetch → GitHub rate limits**: mitigated by the content-addressed cache + optional token;
  `sync` works offline from the store.
- **Windows symlinks**: junctions avoid admin; copy fallback always works.
- **Heuristic scanner**: informs the human gate, not a guarantee; `install` refuses on high risk.
- **MCP v1 vs v2**: pin v1 (stable); revisit when v2 is GA.
