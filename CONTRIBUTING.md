# Contributing to AntoSkills

Thanks for helping make Agent Skills easier and safer to use. This guide covers the dev setup, the
test bar every change must clear, and how to submit a skill to the index.

By participating you agree to the [Code of Conduct](./CODE_OF_CONDUCT.md). For security issues,
**do not open a public issue** — see [SECURITY.md](./SECURITY.md).

## Submitting a skill to the index

The most common contribution. The index (`index/skills.json`) is the allow-list of installable
skills, and entries must meet a quality gate (**≥ 100 GitHub stars or a verified owner**, clean
safety scan, one entry per skill directory).

**Read [docs/INDEX.md](./docs/INDEX.md)** — it has the entry schema, the inclusion policy, and
both submission paths (a direct PR against `index/skills.json`, or the
[skill submission issue form](https://github.com/YforC/AntoSkills/issues/new?template=skill_submission.yml)).

## Development setup

Requires **Node ≥ 20**. Full walkthrough in
[Setup & Usage §5 — Install from source](./docs/SETUP.md#5-install-from-source-development).

```bash
git clone https://github.com/YforC/AntoSkills.git
cd AntoSkills
npm ci
npm run build     # compile TypeScript to dist/
npm test          # unit tests (vitest)
npm run smoke     # offline full-lifecycle + MCP stdio handshake
npm run dev       # run the MCP server over stdio with tsx (no build step)
```

Layout: `src/core/` is a pure library (no MCP dependency), `src/mcp/` is the thin MCP adapter,
`index/skills.json` is the bundled index, `scripts/` builds it, `test/` is vitest + smoke scripts.

## The test bar

Before opening a PR:

```bash
npm test          # must be green
npm run smoke     # required if you touched install, linking, the store, or materialization
npm run lint
npm run typecheck
```

CI runs lint, typecheck, build, unit tests, and both smoke tests on **Ubuntu and Windows** across
**Node 20 / 22 / 24** (`.github/workflows/ci.yml`).

**Windows behavior is load-bearing.** Skills are materialized as directory junctions on Windows
(symlinks elsewhere, copy as fallback), and junctions do not behave like POSIX symlinks — e.g. a
recursive delete can follow them into the store. If your change touches paths, links, or deletion,
think through the Windows case and test it; the CI matrix will catch regressions, but writing the
test yourself is faster.

Behavior changes need tests. Test conventions: isolate all state (temp dir project roots via
`fs.mkdtempSync`, point `ANTOSKILL_HOME` at a temp dir), save/restore env vars and `global.fetch`,
and never hit the network — see `test/sync-update.test.ts` for the GitHub API stubbing pattern.

## Commits and pull requests

- **Keep PRs small and focused** — one logical change per PR reviews faster and reverts cleaner.
- Commit subjects: imperative mood, present tense ("Add X", "Fix Y"), ideally ≤ 72 chars.
- Include tests for any behavior change; update docs the change makes stale.
- **Bilingual docs parity:** `README.md` ↔ `README.zh-CN.md` and `docs/SETUP.md` ↔
  `docs/SETUP.zh-CN.md` are maintained in parallel. If you change one, update its counterpart (a
  best-effort translation is fine; flag it in the PR if you'd like help).
- Index PRs must pass `test/index-schema.test.ts` (runs as part of `npm test` in CI) and meet the
  [inclusion policy](./docs/INDEX.md).

Fill in the PR template checklist — it mirrors the rules above.

## Questions

Open an issue (or a Discussion, if enabled) — happy to help you get a change landed.
