<div align="center">

<img src="../assets/AntoSkills.svg" alt="AntoSkills" width="150">

<h2>Setup & Usage Guide</h2>

<p><strong>Everything you need to install, configure, and run AntoSkills in Claude Code and Codex.</strong></p>

[English](./SETUP.md) · [简体中文](./SETUP.zh-CN.md) · [← Back to README](../README.md)

</div>

---

This guide goes deeper than the README. If you just want the one-liner, see
[Install](../README.md#install). If you want to understand every option — token setup, all four
install paths, every environment variable, the full workflow, team/CI usage, and troubleshooting —
read on.

## Contents

- [1. Prerequisites](#1-prerequisites)
- [2. Get a GitHub token (recommended)](#2-get-a-github-token-recommended)
- [3. Install into Claude Code](#3-install-into-claude-code)
- [4. Install into Codex](#4-install-into-codex)
- [5. Install from source (development)](#5-install-from-source-development)
- [6. Verify the connection](#6-verify-the-connection)
- [7. Configuration reference](#7-configuration-reference)
- [8. Your first session, step by step](#8-your-first-session-step-by-step)
- [9. Team & CI workflow](#9-team--ci-workflow)
- [10. Profiles](#10-profiles)
- [11. Troubleshooting](#11-troubleshooting)
- [12. Updating & uninstalling](#12-updating--uninstalling)

---

## 1. Prerequisites

| Requirement | Why | Check |
| --- | --- | --- |
| **Node.js ≥ 20** | AntoSkills runs on Node's built-in `fetch` and modern ESM. | `node --version` |
| **npm / npx** | Ships with Node; used to launch the server via `npx -y antoskill`. | `npx --version` |
| **A GitHub token** *(recommended)* | Skill content is fetched from GitHub; an unauthenticated client is limited to ~60 requests/hour. | [Section 2](#2-get-a-github-token-recommended) |
| **Claude Code and/or Codex** | The host agents that load the installed skills. | — |

> No `git` binary is required — AntoSkills talks to the GitHub REST API directly. You do not need
> to clone anything to install skills.

---

## 2. Get a GitHub token (recommended)

Discovery, preview, and install fetch skill content from GitHub. Without a token you share the
anonymous rate limit (~60 requests/hour, per IP), which a few `recommend` + `install` calls can
exhaust. A token raises this to 5,000 requests/hour and is the single biggest reliability win.

1. Open **GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens**
   (or [github.com/settings/tokens](https://github.com/settings/tokens)).
2. Generate a token. For public skill repos, **no scopes are required** — a read-only token with
   default public access is enough. (Add `repo` read access only if you index private skill repos.)
3. Copy the token. You will paste it into the MCP server config in the next sections.

AntoSkills reads the token from either **`GITHUB_TOKEN`** or **`GH_TOKEN`** (in that order).

> **Security note:** treat the token like a password. Prefer setting it in the per-tool MCP config
> (below) or your shell profile rather than committing it anywhere.

---

## 3. Install into Claude Code

You have three options. Pick one.

### Option A — CLI (quickest)

```bash
claude mcp add antoskill -- npx -y antoskill
```

To pass a GitHub token and/or other env vars at the same time, use `-e`:

```bash
claude mcp add antoskill \
  -e GITHUB_TOKEN=ghp_your_token_here \
  -- npx -y antoskill
```

By default this registers the server at **local scope** — private to you, in the current project
only. Two flags change that: `-s user` registers it at **user scope**, making it available across
all your projects; `-s project` registers it at **project scope**, writing a `.mcp.json` at the
project root that you can commit and share with your team:

```bash
claude mcp add antoskill -s user -- npx -y antoskill      # all your projects
claude mcp add antoskill -s project -- npx -y antoskill   # shareable .mcp.json
```

### Option B — `.mcp.json` (project-scoped, shareable)

Create `.mcp.json` at your project root and commit it so teammates get the server automatically:

```json
{
  "mcpServers": {
    "antoskill": {
      "command": "npx",
      "args": ["-y", "antoskill"],
      "env": {
        "GITHUB_TOKEN": "ghp_your_token_here"
      }
    }
  }
}
```

> If you commit `.mcp.json`, **do not** hard-code a real token in it. Either omit the `env` block
> and rely on a shell-level `GITHUB_TOKEN`, or reference an environment variable your team sets
> locally.

### Option C — user settings (global, manual)

Add the same `mcpServers` block to your global Claude Code config if you prefer editing settings by
hand. The CLI in Option A does this for you.

---

## 4. Install into Codex

Codex reads MCP servers from `~/.codex/config.toml`. Add:

```toml
[mcp_servers.antoskill]
command = "npx"
args = ["-y", "antoskill"]

# Optional but recommended:
[mcp_servers.antoskill.env]
GITHUB_TOKEN = "ghp_your_token_here"
```

Restart Codex (or start a new session) so it picks up the new server.

> The **same** `SKILL.md` works in both tools, so you can register AntoSkills in Claude Code and
> Codex at once — a single `install_skills` call materializes the skill into `.claude/skills/`
> **and** `.agents/skills/` (Codex's path).

---

## 5. Install from source (development)

To hack on AntoSkills itself, or run an unreleased build:

```bash
git clone https://github.com/YforC/AntoSkills.git
cd AntoSkills
npm install
npm run build        # compiles TypeScript to dist/
```

Then point your agent at the local build instead of `npx`:

```bash
# Claude Code, from inside the cloned repo:
claude mcp add antoskill -- node ./dist/index.js
```

```toml
# Codex: in ~/.codex/config.toml
[mcp_servers.antoskill]
command = "node"
args = ["/absolute/path/to/AntoSkills/dist/index.js"]
```

Useful scripts while developing:

```bash
npm run dev       # run the server over stdio with tsx (no build step)
npm test          # unit tests (vitest)
npm run smoke     # offline full-lifecycle test + MCP stdio handshake
npm run typecheck # type-only check
npm run lint      # eslint
```

---

## 6. Verify the connection

**Claude Code:**

```bash
claude mcp list
```

You should see `antoskill` listed and connected. Inside a session, ask the agent to *"detect this
project"* — it should call the `detect_project` tool and report your stack.

**Codex:** start a session and ask the agent to *"list AntoSkills tools"* or *"recommend skills for
this project."* If the server is wired correctly, the `recommend_skills` tool runs.

**Sanity check the server directly** (any platform) — it should print a running line to stderr and
then wait for JSON-RPC on stdin:

```bash
npx -y antoskill
# → antoskill MCP server running on stdio.
# (press Ctrl-C to exit; it's waiting for an MCP client)
```

---

## 7. Configuration reference

All configuration is via environment variables, set in the MCP server's `env` block (recommended)
or your shell.

### Common

| Env var | Default | Purpose |
| --- | --- | --- |
| `GITHUB_TOKEN` | *(none)* | Raises GitHub API rate limits (60 → 5,000 req/hr) and enables private skill repos. `GH_TOKEN` is also accepted. |
| `ANTOSKILL_INDEX_URL` | *(bundled)* | An online `skills.json` index URL **or a local file path**, replacing the index bundled in the package. See [Online index](#online-index). |
| `ANTOSKILL_HOME` | `~/.antoskill` | Root of the content-addressed store and caches. |
| `ANTOSKILL_MAX_INSTALL` | `8` | Max skills installable per project — a token-budget guard (see below). Override per environment. |

### Advanced / tuning

| Env var | Default | Purpose |
| --- | --- | --- |
| `ANTOSKILL_GH_RETRIES` | `2` | Retry attempts for transient GitHub failures (network, timeout, 5xx). Rate-limits and other 4xx are never retried. |
| `ANTOSKILL_GH_TIMEOUT_MS` | `15000` | Per-request timeout for GitHub API calls. |
| `ANTOSKILL_INDEX_TIMEOUT_MS` | `10000` | Timeout when fetching a remote index. |
| `ANTOSKILL_INDEX_TTL_MS` | `900000` | How long a fetched remote index is cached in-process (15 min). A disk cache also survives across runs. |

### Why `ANTOSKILL_MAX_INSTALL` exists

Claude Code and Codex load the **name + description of every installed skill** into the agent's
context at startup, and that budget is capped (Codex ≈ 2% of context / 8000 chars). Past it,
descriptions are truncated and some skills are silently dropped. So AntoSkills' model is **a large
candidate index but a small installed set**: the cap (default 8) keeps the per-session load cheap
and lossless. If you genuinely need more in one project, pass `allowOverflow: true` to
`install_skills`, or raise the cap with this variable.

### Online index

The index ships bundled, but pointing AntoSkills at a hosted `skills.json` means every user picks
up the latest curated list without reinstalling:

```bash
claude mcp add antoskill \
  -e ANTOSKILL_INDEX_URL=https://raw.githubusercontent.com/YforC/AntoSkills/main/index/skills.json \
  -e GITHUB_TOKEN=ghp_your_token_here \
  -- npx -y antoskill
```

Updating the index then becomes a `git push`. Installs still pin each skill to an immutable commit
SHA, so a changing index never alters what's already installed.

`ANTOSKILL_INDEX_URL` also accepts a **local file path** — an absolute path to a `skills.json` on
disk (handy for air-gapped setups, internal mirrors, or testing a custom index):

```
ANTOSKILL_INDEX_URL=D:\indexes\skills.json
```

On Windows, MSYS/Git-Bash-style paths like `/d/indexes/skills.json` are normalized automatically.

---

## 8. Your first session, step by step

You drive AntoSkills by talking to your agent in plain language. Here's the full arc, naming the
tool behind each step. **Read** tools run freely; **write** tools are your confirmation gate.

### Step 1 — Detect the project *(`detect_project`, read)*

> *"What stack does AntoSkills detect for this project?"*

The server reads your manifests (`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, …) and
returns a fingerprint: languages, frameworks, package managers, and the flat tag set used for
matching.

### Step 2 — Get recommendations *(`recommend_skills`, read)*

> *"Recommend skills for this project."*

Returns the top matches (default 10, max 50 via `limit`) ranked by tag overlap plus quality signals
(stars, recency, tests, verified). Each result explains **why it matched**. Already-installed skills
are excluded unless you ask (`includeInstalled: true`).

### Step 3 — Preview before trusting *(`preview_skill`, read)*

> *"Preview `anthropic-frontend-design`."*

Resolves the index ref to an **immutable commit SHA**, fetches the skill's files, and shows its
`SKILL.md`, file list, and a **static safety scan**. The scan flags executable payloads, network
egress, shell-outs, secret/env access, install hooks, and obfuscation, and assigns a risk score
(0–100). You can preview any indexed `id`, optionally at a specific `ref`.

### Step 4 — Install *(`install_skills`, write — your gate)*

> *"Install `anthropic-frontend-design` and `anthropic-webapp-testing`."*

For each skill, AntoSkills:

1. Resolves the ref to a commit SHA and re-scans.
2. **Refuses any skill with risk ≥ 40** unless you pass `acknowledgeRisk: true`.
3. Downloads the content into the content-addressed store (`~/.antoskill/store/<hash>`).
4. Materializes it into each target tool's skills dir (link, with copy fallback).
5. Records an immutable **SHA + content hash** in `skills.lock`.

Targets auto-detect: `.claude/` present → Claude Code; `.agents/`, `.codex/`, or `AGENTS.md`
present → Codex; if neither is found, **both**. Override with `targets: ["claude"]` or
`["codex"]`. Force a materialization strategy with `linkMode` (`auto` | `junction` | `symlink` |
`copy`).

### Step 5 — Confirm what's installed *(`list_installed`, read)*

> *"What skills are installed?"*

Lists everything in `skills.lock` with its pinned SHA and targets.

### Step 6 — Health check anytime *(`doctor`, read)*

> *"Run the AntoSkills doctor."*

Diagnoses target tools, the store, broken links, and lock drift — your go-to when something looks
off.

---

## 9. Team & CI workflow

AntoSkills is built so a team gets **byte-for-byte identical** skills:

1. **Commit `skills.lock`** (at the project root). This is the source of truth — it records each
   skill's pinned SHA, content hash, targets, and link type.
2. **Do not commit** the materialized links. AntoSkills writes a scoped `.gitignore` inside each
   `.claude/skills/` and `.agents/skills/` that ignores the links but keeps the `.gitignore`
   tracked.
3. **Teammates and CI run `sync`** *(`sync`, write)* to rebuild the exact skills from the lockfile:

   > *"Sync AntoSkills."*

   `sync` rebuilds the store entries and per-project links from the pinned SHAs, and verifies store
   integrity (disable with `verify: false`). Because content is content-addressed, this works
   **offline** as long as the store is warm — even if an upstream repo later disappears.

In CI, register the server (or run the built `dist/index.js`) with a `GITHUB_TOKEN` available, then
invoke `sync` through your MCP client before the agent runs.

---

## 10. Profiles

When you want *many* skills available but not all loaded at once (remember the token budget),
define **profiles** — named groups you switch between.

- **Define** *(`define_profile`, write):*
  > *"Define a `frontend` profile with `anthropic-frontend-design`, `anthropic-web-artifacts-builder`, and `anthropic-webapp-testing`."*
- **List** *(`list_profiles`, read):*
  > *"What profiles are defined, and which is active?"*
- **Activate** *(`activate_profile`, write):*
  > *"Activate the `backend` profile."* — installs that group and **removes** the managed skills not in it, so the project always holds just one group.

Definitions live in a project-level `antoskill.profiles.json` you can commit:

```json
{
  "active": "frontend",
  "profiles": {
    "frontend": ["anthropic-frontend-design", "anthropic-web-artifacts-builder", "anthropic-webapp-testing"],
    "backend":  ["anthropic-mcp-builder", "anthropic-claude-api"]
  }
}
```

---

## 11. Troubleshooting

### "GitHub API rate limit exceeded"

You're hitting the anonymous limit. Set `GITHUB_TOKEN` (or `GH_TOKEN`) in the server's `env` block
([Section 2](#2-get-a-github-token-recommended)) and restart the session. This is by far the most
common issue.

### The server isn't listed / won't connect

- Confirm `node --version` is **≥ 20**.
- Run `npx -y antoskill` directly — it should print `antoskill MCP server running on stdio.` to
  stderr. If `npx` reports it can't find the package (`404 Not Found`), the package **may not be
  published to npm yet** — install from source instead
  ([Section 5](#5-install-from-source-development)) and register `node ./dist/index.js`.
- In Claude Code, re-check with `claude mcp list`. In Codex, confirm the `[mcp_servers.antoskill]`
  block is in `~/.codex/config.toml` and restart.

### Behind a corporate proxy

AntoSkills uses Node's built-in `fetch` for all GitHub and index requests, and Node's `fetch` does
**not** honor the `HTTP_PROXY`/`HTTPS_PROXY` environment variables by default — so behind a
mandatory proxy, fetches fail even though `curl` works. Workarounds:

- On **Node ≥ 24**, set `NODE_USE_ENV_PROXY=1` in the server's `env` block so `fetch` respects
  `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY`.
- Point `ANTOSKILL_INDEX_URL` at an **internal mirror** of `skills.json`, or at a **local file
  path** (see [Section 7](#7-configuration-reference)).
- Note that `GITHUB_TOKEN` only raises rate limits — it does not help if the proxy blocks
  `api.github.com` outright.

### Skills install but the links look odd (Windows)

On Windows, AntoSkills materializes skills as **directory junctions** (no admin rights needed),
falling back to a **copy** if junction creation fails — it never attempts symlinks on Windows. A
junction behaves like a real directory. The copy fallback is automatic, but you can also force it
explicitly:

> *"Install … with linkMode copy."*

Never manually recurse-delete a junction with a generic tool that follows it — use `remove_skill`
or `sync`, which handle link types correctly.

### "Project root" resolves to the wrong place

AntoSkills finds the root by walking up for a known manifest (`package.json`, `pyproject.toml`,
`go.mod`, `Cargo.toml`, `.git`, …). If detection is off, pass an explicit absolute `projectRoot` to
any tool, e.g.:

> *"Recommend skills for the project at `D:\\work\\my-app`."*

(On Windows, MSYS/Git-Bash-style paths like `/d/work/my-app` are normalized automatically.)

### A high-risk skill is refused

That's the safety gate doing its job — any skill scoring **≥ 40** is blocked. Run `preview_skill`
to read the findings. If you've reviewed it and accept the risk, re-run install with
`acknowledgeRisk: true`.

### Hitting the install cap

The default cap is **8** skills per project. Either remove skills you don't need (`remove_skill`),
raise `ANTOSKILL_MAX_INSTALL`, use **profiles** to swap groups, or pass `allowOverflow: true` for a
one-off.

---

## 12. Updating & uninstalling

### Update a skill to a newer version *(`update_skill`, write)*

> *"Update `anthropic-frontend-design` to the latest."*

Resolves a newer SHA (default `latest`, or a specific `toRef`), **re-scans** it, and re-pins
`skills.lock`. A newly high-risk version is refused unless you pass `acknowledgeRisk: true`.

### Remove a skill *(`remove_skill`, write)*

> *"Remove `anthropic-webapp-testing`."*

Deletes its links from every target and drops it from `skills.lock`. Unused store content is
garbage-collected.

### Remove the server

- **Claude Code:** `claude mcp remove antoskill` (or delete the block from `.mcp.json` / settings).
- **Codex:** delete the `[mcp_servers.antoskill]` block from `~/.codex/config.toml`.
- **Store:** delete `~/.antoskill/` (or your `ANTOSKILL_HOME`) to reclaim cached content.

---

<div align="center">

[← Back to README](../README.md) · [简体中文教程](./SETUP.zh-CN.md)

</div>
