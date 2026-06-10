#!/usr/bin/env node
/**
 * enrich-index.mjs — turn the candidate index into a curated index by querying GitHub for
 * each repo's stars + last-push, then filtering by a quality threshold.
 *
 * Input : index/skills.candidates.json  (from build-index.mjs)
 * Output: index/skills.json             (the curated index antoskill ships)
 *
 * Quality gate (a candidate is KEPT if):
 *   - its repo has >= MIN_STARS stars (default 100), OR
 *   - its repo owner is on the VERIFIED_OWNERS allow-list (official vendors / known maintainers).
 * Repos that 404 / are private / error out are dropped (logged).
 *
 * Requires GITHUB_TOKEN (or GH_TOKEN) in the environment. Repo metadata is queried once per
 * unique repo (not per skill), so ~700 repos cost ~700 API calls — well under the 5000/hr
 * authenticated limit.
 *
 * Usage:
 *   GITHUB_TOKEN=... node scripts/enrich-index.mjs [minStars]
 */

import fs from "node:fs";
import { inferTags } from "./lib/infer-tags.mjs";

const CAND = process.env.ANTOSKILL_CAND ?? "index/skills.candidates.json";
const OUT = process.env.ANTOSKILL_OUT ?? "index/skills.json";
const MIN_STARS = Number.parseInt(process.argv[2] ?? process.env.MIN_STARS ?? "100", 10);

const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
if (!TOKEN) {
    console.error("ERROR: set GITHUB_TOKEN (or GH_TOKEN) in the environment.");
    process.exit(1);
}

// Owners we trust regardless of star count (official vendors / well-known maintainers).
const VERIFIED_OWNERS = new Set([
    "anthropics",
    "angular",
    "google",
    "cypress-io",
    "coderabbitai",
    "antonbabenko",
    "AvdLee",
    "czlonkowski",
    "vercel",
    "cloudflare",
    "supabase",
    "prisma",
    "hashicorp",
    "microsoft",
    "openai",
    "stripe",
    "playwright-community",
]);

const headers = {
    "User-Agent": "antoskill-enrich",
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    Authorization: `Bearer ${TOKEN}`,
};

async function getRepoMeta(repo) {
    const res = await fetch(`https://api.github.com/repos/${repo}`, { headers });
    if (res.status === 404) return { gone: true };
    if (res.status === 403 || res.status === 429) {
        const rem = res.headers.get("x-ratelimit-remaining");
        if (rem === "0") throw new Error("RATE_LIMIT");
    }
    if (!res.ok) return { error: res.status };
    const j = await res.json();
    return {
        stars: j.stargazers_count ?? 0,
        lastCommit: j.pushed_at ?? j.updated_at,
        archived: !!j.archived,
        defaultBranch: j.default_branch,
    };
}

/** Max skill dirs to take from a single discovered repo, so one big repo can't dominate. */
const MAX_DISCOVERED_PER_REPO = 8;

/**
 * Discover the directories that contain a SKILL.md in a repo, by reading its recursive git tree
 * at the default branch. Returns [{ path, name }]. Empty on error / no SKILL.md.
 */
async function discoverSkillDirs(repo, defaultBranch) {
    const res = await fetch(`https://api.github.com/repos/${repo}/git/trees/${defaultBranch}?recursive=1`, { headers });
    if (res.status === 403 || res.status === 429) {
        const rem = res.headers.get("x-ratelimit-remaining");
        if (rem === "0") throw new Error("RATE_LIMIT");
    }
    if (!res.ok) return [];
    const j = await res.json();
    if (!Array.isArray(j.tree)) return [];
    const dirs = [];
    for (const item of j.tree) {
        if (item.type !== "blob") continue;
        if (!/(^|\/)SKILL\.md$/.test(item.path)) continue;
        const dir = item.path.replace(/\/?SKILL\.md$/, "");
        const name = dir === "" ? repo.split("/")[1] : dir.split("/").pop();
        dirs.push({ path: dir === "" ? "." : dir, name });
    }
    return dirs.slice(0, MAX_DISCOVERED_PER_REPO);
}

const cand = JSON.parse(fs.readFileSync(CAND, "utf8"));
const skills = cand.skills;

// Unique repos.
const repos = [...new Set(skills.map((s) => s.source.repo))];
console.error(`candidates: ${skills.length} across ${repos.length} unique repos`);
console.error(`threshold: stars >= ${MIN_STARS} OR verified owner; querying...`);

const meta = new Map();
let done = 0;
for (const repo of repos) {
    try {
        meta.set(repo, await getRepoMeta(repo));
    } catch (e) {
        if (e.message === "RATE_LIMIT") {
            console.error(`\nRATE LIMIT hit after ${done} repos. Partial results will be used.`);
            break;
        }
        meta.set(repo, { error: "fetch" });
    }
    done++;
    if (done % 50 === 0) console.error(`  ...${done}/${repos.length}`);
}

// Filter + enrich. Discovery placeholders (needsDiscovery) that pass the quality gate are
// expanded by reading the repo's git tree into one real entry per SKILL.md directory.
const kept = [];
const keptIds = new Set();
const keptRepoPath = new Set();
let droppedLowStar = 0;
let droppedGone = 0;
let droppedArchived = 0;
let discoveredRepos = 0;
let discoveredEntries = 0;
let rateLimited = false;

function slugId(repo, name) {
    const owner = repo.split("/")[0];
    const base = `${owner}-${name}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    return base || repo.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
}

function pushEntry(entry) {
    if (keptIds.has(entry.id)) return false;
    const rp = `${entry.source.repo}|${entry.source.path}`;
    if (keptRepoPath.has(rp)) return false;
    keptIds.add(entry.id);
    keptRepoPath.add(rp);
    kept.push(entry);
    return true;
}

for (const s of skills) {
    const m = meta.get(s.source.repo);
    if (!m || m.gone || m.error) {
        droppedGone++;
        continue;
    }
    if (m.archived) {
        droppedArchived++;
        continue;
    }
    const owner = s.source.repo.split("/")[0];
    const verified = VERIFIED_OWNERS.has(owner);
    if (!verified && (m.stars ?? 0) < MIN_STARS) {
        droppedLowStar++;
        continue;
    }
    const signals = { stars: m.stars, lastCommit: m.lastCommit, verified };
    const branch = m.defaultBranch || "main";

    if (s.needsDiscovery) {
        // Expand the repo into one entry per SKILL.md directory found in its tree.
        if (rateLimited) continue;
        let dirs;
        try {
            dirs = await discoverSkillDirs(s.source.repo, branch);
        } catch (e) {
            if (e.message === "RATE_LIMIT") {
                rateLimited = true;
                console.error(`\nRATE LIMIT during tree discovery; stopping discovery (kept what we have).`);
                continue;
            }
            dirs = [];
        }
        if (dirs.length > 0) discoveredRepos++;
        for (const d of dirs) {
            const tags = inferTags(`${d.name} ${d.path} ${s.description}`);
            const added = pushEntry({
                id: slugId(s.source.repo, d.name),
                name: d.name,
                description: (s.description || d.name).slice(0, 200),
                source: { type: "github", repo: s.source.repo, path: d.path, ref: branch },
                tags,
                signals,
            });
            if (added) discoveredEntries++;
        }
        continue;
    }

    // Direct candidate (had an explicit /tree/path in the README).
    const ref = s.source.ref === "main" && m.defaultBranch && m.defaultBranch !== "main" ? m.defaultBranch : s.source.ref;
    pushEntry({
        id: s.id,
        name: s.name,
        description: s.description,
        source: { ...s.source, ref },
        tags: s.tags,
        signals,
    });
}

// Sort by (verified desc, stars desc, id) for a stable, readable index.
kept.sort((a, b) => {
    const va = a.signals.verified ? 1 : 0;
    const vb = b.signals.verified ? 1 : 0;
    if (va !== vb) return vb - va;
    if ((b.signals.stars ?? 0) !== (a.signals.stars ?? 0)) return (b.signals.stars ?? 0) - (a.signals.stars ?? 0);
    return a.id.localeCompare(b.id);
});

const out = { indexVersion: 1, skills: kept };
fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");

console.error("");
console.error(`KEPT:     ${kept.length}`);
console.error(`  discovered via tree: ${discoveredEntries} entries from ${discoveredRepos} repo-root repos`);
console.error(`dropped (low star): ${droppedLowStar}`);
console.error(`dropped (gone/error): ${droppedGone}`);
console.error(`dropped (archived): ${droppedArchived}`);
console.error(`verified-owner entries: ${kept.filter((s) => s.signals.verified).length}`);
if (rateLimited) console.error(`NOTE: rate limit hit during discovery — re-run to complete.`);
console.error(`-> ${OUT}`);
