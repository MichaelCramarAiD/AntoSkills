# Security Policy

AntoSkills is a supply-chain security tool: it vets Agent Skills with a static scanner, pins
installs to immutable commit SHAs plus content hashes in `skills.lock`, and only installs ids from
an allow-listed index. Weaknesses in those guarantees are security bugs — please report them
privately.

## Supported versions

| Version | Supported |
| --- | --- |
| Latest 0.x release | Yes |
| Older releases | No — upgrade to the latest release |

## Reporting a vulnerability

**Do not open a public issue.** Use GitHub's private vulnerability reporting:

1. Go to the repository's **Security** tab.
2. Click **Report a vulnerability** (or open <https://github.com/YforC/AntoSkills/security/advisories/new>).
3. Include a description, reproduction steps, the affected version, and impact.

You will receive an acknowledgement **within 72 hours**, followed by a triage verdict and a fix or
mitigation timeline. Please keep the report private until a fix is released (coordinated
disclosure). There is **no bug bounty**; credit is given in the release notes unless you ask
otherwise.

## Scope

Reports about the following are in scope and treated as security issues:

- **Scanner evasion / false negatives** — skill content that performs flagged behavior
  (pipe-to-shell, remote exec/eval, network egress, secret/env access, install hooks, obfuscation,
  destructive filesystem ops) but scores below the refuse threshold or evades the rules entirely.
- **Index entry poisoning** — circumventing the allow-list so a non-indexed source gets installed,
  or crafting index entries that cause installs from an unintended repo/path/ref.
- **Junction / symlink / path escapes** — skill file paths or materialization steps that read or
  write outside the skill directory, the store, or the project's skills directories
  (e.g. `..` traversal, absolute paths, reserved names, link-following deletion).
- **Store or lockfile integrity bypasses** — content that passes integrity verification while
  differing from the pinned SHA, hash collisions in practice, or tampering that `sync`/`doctor`
  fails to detect.
- **MCP tool-boundary issues** — read-only tools performing writes, bypassing the high-risk
  acknowledgement gate, the install cap, or the human-confirmation model.

Out of scope: vulnerabilities in third-party skills themselves (report those upstream; the scanner
is a heuristic aid, not a guarantee), GitHub API availability, and issues requiring an
already-compromised machine or `ANTOSKILL_HOME`.
