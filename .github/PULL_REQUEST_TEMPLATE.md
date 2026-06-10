<!-- Thanks for contributing! Keep the PR small and focused — see CONTRIBUTING.md. -->

## What & why

<!-- What does this change do, and what problem does it solve? Link related issues: Fixes #123 -->

## Checklist

- [ ] `npm test` is green locally (vitest).
- [ ] `npm run smoke` is green, **required** if this touches install, linking, the store, or materialization.
- [ ] `npm run lint` and `npm run typecheck` pass.
- [ ] **Windows considered** — junctions are not POSIX symlinks; path handling, link creation, and deletion behave differently (CI runs Ubuntu *and* Windows).
- [ ] Behavior changes come with tests.
- [ ] **Index PRs** (`index/skills.json`): `test/index-schema.test.ts` passes and every entry meets the [inclusion policy](../docs/INDEX.md) (≥ 100 stars or verified owner, `SKILL.md` present, unique id, one entry per skill dir).
- [ ] Docs updated where this change makes them stale — **including zh-CN parity** for `README.md` ↔ `README.zh-CN.md` and `docs/SETUP.md` ↔ `docs/SETUP.zh-CN.md`.

## Notes for reviewers

<!-- Anything non-obvious: design trade-offs, follow-ups, areas you want extra eyes on. -->
