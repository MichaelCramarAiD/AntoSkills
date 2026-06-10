#!/usr/bin/env node
/**
 * build-index.mjs — generate antoskill's candidate index from the VoltAgent
 * awesome-agent-skills list.
 *
 * Pipeline:
 *   1. Read a local clone's README.md (pass its path as argv[2], or set VOLT_README).
 *   2. Parse "- **[name](url)** - description" entries.
 *   3. Infer fingerprint tags from name + description via a keyword dictionary.
 *   4. Emit a candidate index (JSON) to argv[3] (default index/skills.candidates.json),
 *      with `source.ref` defaulted to "main" and `signals` left empty (stars filled later
 *      by enrich-index.mjs, which needs a GitHub token).
 *
 * This is deterministic and needs no network — so it can run anytime. Re-run it when the
 * upstream list updates. Quality filtering (by stars) happens in the separate enrich step.
 *
 * Usage:
 *   node scripts/build-index.mjs <path-to-volt-README.md> [out.json]
 */

import fs from "node:fs";
import path from "node:path";

const readmePath = process.argv[2] ?? process.env.VOLT_README;
const outPath = process.argv[3] ?? "index/skills.candidates.json";

if (!readmePath || !fs.existsSync(readmePath)) {
    console.error("Usage: node scripts/build-index.mjs <path-to-volt-README.md> [out.json]");
    console.error("  (clone VoltAgent/awesome-agent-skills and point at its README.md)");
    process.exit(1);
}

// --- tag inference (shared with enrich-index.mjs) ---
import { inferTags as inferTagsFromText } from "./lib/infer-tags.mjs";

function inferTags(name, desc) {
    return inferTagsFromText(`${name} ${desc}`);
}

/** Parse a github url into {repo, path, ref}. Handles /tree/<ref>/<path> and bare repo urls. */
function parseGithubUrl(url) {
    const m = /github\.com\/([^/]+)\/([^/]+)(?:\/tree\/([^/]+)\/(.+))?/.exec(url);
    if (!m) return null;
    const repo = `${m[1]}/${m[2]}`.replace(/\.git$/, "");
    const ref = m[3];
    const subpath = m[4];
    return { repo, ref, path: subpath };
}

/** Make a stable id from "owner/skill-name". */
function makeId(name, repo) {
    const base = name.replace(/^[^/]+\//, ""); // drop "owner/" prefix if present in the link text
    const slug = base
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
    return slug || repo.split("/")[1].toLowerCase();
}

const lines = fs.readFileSync(readmePath, "utf8").split(/\r?\n/);
const entryRx = /^\s*-\s*\*\*\[([^\]]+)\]\(([^)]+)\)\*\*\s*-?\s*(.*)$/;

const seen = new Set();
const skills = [];
const seenRepoRoot = new Set();
let parsed = 0;
let repoRootMarked = 0;

for (const line of lines) {
    const m = entryRx.exec(line);
    if (!m) continue;
    parsed++;
    const [, name, url, descRaw] = m;
    const desc = descRaw.replace(/\s+/g, " ").trim();
    const g = parseGithubUrl(url);
    if (!g) continue;

    const skillPath = g.path;
    if (!skillPath) {
        // Repo-root link: the SKILL.md location is unknown from the README. Instead of dropping
        // these (which loses the long tail of single-skill repos), emit ONE discovery placeholder
        // per unique repo; the online enrich step expands it by querying the repo's git tree.
        if (seenRepoRoot.has(g.repo)) continue;
        seenRepoRoot.add(g.repo);
        repoRootMarked++;
        skills.push({
            id: `__discover__${g.repo.replace(/[^A-Za-z0-9]+/g, "-")}`,
            name: name.replace(/^[^/]+\//, ""),
            description: desc.slice(0, 200) || name,
            source: { type: "github", repo: g.repo, path: null, ref: g.ref ?? null },
            tags: inferTags(name, desc),
            signals: {},
            needsDiscovery: true,
        });
        continue;
    }

    const id = makeId(name, g.repo);
    if (seen.has(id)) continue;
    seen.add(id);

    skills.push({
        id,
        name: name.replace(/^[^/]+\//, ""),
        description: desc.slice(0, 200) || name,
        source: { type: "github", repo: g.repo, path: skillPath, ref: g.ref ?? "main" },
        tags: inferTags(name, desc),
        signals: {},
        needsDiscovery: false,
    });
}

const out = { indexVersion: 1, skills };
fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + "\n");

const tagged = skills.filter((s) => s.tags.length > 0).length;
const directCount = skills.filter((s) => !s.needsDiscovery).length;
console.error(`parsed entries: ${parsed}`);
console.error(`candidates written: ${skills.length}  (${directCount} with explicit path, ${repoRootMarked} repo-root marked for tree discovery)`);
console.error(`with >=1 inferred tag: ${tagged} (${Math.round((tagged / skills.length) * 100)}%)`);
console.error(`-> ${outPath}  (run enrich-index.mjs next to discover + filter by stars)`);
