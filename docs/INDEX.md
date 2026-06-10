# The Skills Index — Schema, Policy, and How to Submit

[`index/skills.json`](../index/skills.json) is AntoSkills' curated index: a list of *pointers* to
skills in upstream GitHub repos. It is also the **allow-list** — the agent can only install ids
that appear here, never an arbitrary URL. That makes index quality a security property, so entries
are gated and validated.

This document covers the entry schema, the inclusion policy, the two ways to submit a skill, and
how the automated pipeline that builds the index works.

## Entry schema

The index document is `{ "indexVersion": 1, "skills": [IndexEntry, ...] }`. Each entry mirrors the
`IndexEntry` type in [`src/core/types.ts`](../src/core/types.ts):

| Field | Type | Required | Meaning |
| --- | --- | :---: | --- |
| `id` | string | yes | Stable, **unique**, lowercase kebab-case. The only thing the agent can install by. |
| `name` | string | yes | Display name (usually mirrors the `SKILL.md` `name`). |
| `description` | string | yes | One-line summary shown in recommendations. Keep it ≤ 200 chars. |
| `source.type` | `"github"` | yes | Only GitHub sources are supported. |
| `source.repo` | string | yes | `owner/name`. |
| `source.path` | string | yes | Path to the directory containing `SKILL.md`, POSIX-style. Use `"."` when `SKILL.md` sits at the repo root. No `..`, no absolute paths, no backslashes. |
| `source.ref` | string | yes | Branch/tag to track (usually the repo's default branch). Install resolves this to an immutable commit SHA — the index never pins SHAs itself. |
| `tags` | string[] | yes | Fingerprint tags this skill matches, e.g. `["react", "testing"]`. Lowercase; reuse the vocabulary in [`scripts/lib/infer-tags.mjs`](../scripts/lib/infer-tags.mjs). |
| `signals` | object | no | Quality signals: `stars` (number), `lastCommit` (ISO timestamp), `hasTests` (bool), `verified` (bool — set only by maintainers for allow-listed owners). |

A real entry:

```json
{
  "id": "anthropic-pdf",
  "name": "pdf",
  "description": "Create, edit, and extract content from PDF files (forms, merging, text/table extraction).",
  "source": {
    "type": "github",
    "repo": "anthropics/skills",
    "path": "skills/pdf",
    "ref": "main"
  },
  "tags": ["pdf", "documents", "python"],
  "signals": { "verified": true, "hasTests": false }
}
```

**Id naming convention** (matches existing entries like `anthropic-pdf`, `cypress-author`,
`threejs-shaders`): `<owner>-<skill-dir-name>`, lowercased, non-alphanumerics collapsed to `-`. A
recognizable short form of the owner is fine when unambiguous (`anthropic-…` for
`anthropics/skills`). Ids must be unique across the whole index — duplicates are rejected at load
time (`validateIndex` in [`src/core/registry.ts`](../src/core/registry.ts)).

## Inclusion policy

An entry is accepted when **all** of these hold:

1. **Quality gate:** the source repo has **≥ 100 GitHub stars**, *or* its owner is on the
   `VERIFIED_OWNERS` allow-list in [`scripts/enrich-index.mjs`](../scripts/enrich-index.mjs)
   (official vendors and well-known maintainers — e.g. `anthropics`, `microsoft`, `vercel`,
   `cypress-io`). Adding an owner to that list is a maintainer decision; propose it in the PR.
2. **Alive and public:** the repo is publicly accessible and not archived.
3. **It is a real skill:** `source.path` contains a `SKILL.md` at `source.ref`.
4. **Clean safety scan:** `preview_skill <id>` must pass the static scan without high-risk
   findings (risk score < 40). Skills that legitimately need risky capabilities can still be
   listed, but expect scrutiny and document why in the PR.
5. **One entry per skill directory:** no two entries may point at the same `repo` + `path`. Large
   multi-skill repos are capped at 8 auto-discovered entries so one repo can't dominate the index.

Entries that later fail the gate (repo deleted, archived, or compromised) are removed when the
index is rebuilt.

## How to submit a skill

Two paths — pick whichever you prefer:

### A. Pull request (fastest)

1. Edit [`index/skills.json`](../index/skills.json) directly, adding one entry per skill directory
   following the schema above. Leave `signals.verified` unset unless the owner is already on the
   allow-list.
2. Run `npm test` — `test/index-schema.test.ts` validates the index (schema shape, unique ids,
   safe paths) and runs in CI on every PR.
3. In the PR description, state the repo's star count and link the skill's `SKILL.md`.

### B. Issue form

Open a [skill submission](https://github.com/YforC/AntoSkills/issues/new?template=skill_submission.yml)
issue. A maintainer (or the next pipeline run) turns accepted submissions into index entries.

## How the automated pipeline works

The bundled index is generated, not hand-written; manual PRs are merged on top and preserved when
they survive the same gate. Two scripts:

1. **[`scripts/build-index.mjs`](../scripts/build-index.mjs)** — parses a local clone of the
   [VoltAgent/awesome-agent-skills](https://github.com/VoltAgent/awesome-agent-skills) README into
   candidate entries (`index/skills.candidates.json`). Deterministic and offline. Links to a
   specific `/tree/<ref>/<path>` become direct candidates; bare repo-root links become one
   *discovery placeholder* per repo, expanded later.

   ```bash
   node scripts/build-index.mjs <path-to-volt-README.md>
   ```

2. **[`scripts/enrich-index.mjs`](../scripts/enrich-index.mjs)** — needs `GITHUB_TOKEN` (or
   `GH_TOKEN`). Queries each unique repo once for stars / last push / archived / default branch,
   applies the quality gate (`>= 100` stars or verified owner; configurable via the first arg or
   `MIN_STARS`), expands discovery placeholders by reading the repo's recursive git tree to find
   every `SKILL.md` directory (max 8 per repo), dedupes by id and by `repo|path`, sorts by
   (verified, stars, id), and writes `index/skills.json`.

   ```bash
   GITHUB_TOKEN=... node scripts/enrich-index.mjs [minStars]
   ```

Re-running the pipeline refreshes `signals` and picks up upstream list changes. Because installs
pin an immutable commit SHA in `skills.lock`, a changing index never alters what users already have
installed.

## Validation

`test/index-schema.test.ts` runs as part of `npm test` and therefore in CI on every PR — it is the
merge gate for index changes. Locally:

```bash
npx vitest run test/index-schema.test.ts
```

Users can also point `ANTOSKILL_INDEX_URL` at this repo's raw `index/skills.json` (or their own
fork) to track the index without reinstalling — see
[Setup & Usage — Online index](./SETUP.md#online-index).
