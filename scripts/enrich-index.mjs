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

// Filter + enrich.
const kept = [];
let droppedLowStar = 0;
let droppedGone = 0;
let droppedArchived = 0;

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
    // If the candidate's ref is just "main" but the repo's default branch differs, fix it.
    const ref = s.source.ref === "main" && m.defaultBranch && m.defaultBranch !== "main" ? m.defaultBranch : s.source.ref;
    kept.push({
        ...s,
        source: { ...s.source, ref },
        signals: {
            stars: m.stars,
            lastCommit: m.lastCommit,
            verified,
        },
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
console.error(`dropped (low star): ${droppedLowStar}`);
console.error(`dropped (gone/error): ${droppedGone}`);
console.error(`dropped (archived): ${droppedArchived}`);
console.error(`verified-owner entries: ${kept.filter((s) => s.signals.verified).length}`);
console.error(`-> ${OUT}`);
