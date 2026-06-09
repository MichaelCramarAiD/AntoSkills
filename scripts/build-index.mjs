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

// --- tag inference dictionary: keyword (regex, word-boundary-ish) -> tag(s) ---
// Order doesn't matter; all matches accumulate. Keep keys lowercase; we match lowercased text.
const TAG_RULES = [
    [/\breact\b/, ["react", "frontend"]],
    [/\bnext\.?js\b/, ["nextjs", "react", "frontend"]],
    [/\bvue\b/, ["vue", "frontend"]],
    [/\bsvelte\b/, ["svelte", "frontend"]],
    [/\bangular\b/, ["angular", "typescript", "frontend"]],
    [/\bsolid(js| )/, ["solid", "frontend"]],
    [/\bastro\b/, ["astro", "frontend"]],
    [/\bremix\b/, ["remix", "react", "frontend"]],
    [/\btailwind\b/, ["tailwind", "css", "frontend"]],
    [/\bshadcn\b/, ["shadcn", "react", "frontend"]],
    [/\bcss\b|\bscss\b/, ["css", "frontend"]],
    [/\bthree\.?js\b|\bwebgl\b/, ["threejs", "3d", "frontend"]],
    [/\bd3\b|\bdataviz\b|data visuali/, ["dataviz", "frontend"]],
    [/\bfrontend\b|\bui\b|\bux\b/, ["frontend", "ui"]],

    [/\bnode\.?js\b|\bnode\b/, ["nodejs", "javascript"]],
    [/\bexpress\b/, ["express", "nodejs", "backend"]],
    [/\bfastify\b/, ["fastify", "nodejs", "backend"]],
    [/\bnest\.?js\b/, ["nestjs", "nodejs", "backend"]],
    [/\bbun\b/, ["bun", "javascript"]],
    [/\bdeno\b/, ["deno", "typescript"]],
    [/\btypescript\b|\bts\b/, ["typescript"]],
    [/\bjavascript\b|\bjs\b/, ["javascript"]],

    [/\bpython\b|\bpy\b/, ["python"]],
    [/\bdjango\b/, ["django", "python", "backend"]],
    [/\bflask\b/, ["flask", "python", "backend"]],
    [/\bfastapi\b/, ["fastapi", "python", "backend"]],
    [/\bpydantic\b/, ["pydantic", "python"]],
    [/\bpandas\b|\bnumpy\b/, ["pandas", "python", "data"]],
    [/\bpytorch\b|\btensorflow\b|\bml\b|machine learning/, ["ml", "python"]],

    [/\bgo\b|\bgolang\b/, ["go"]],
    [/\brust\b/, ["rust"]],
    [/\bruby\b/, ["ruby"]],
    [/\brails\b/, ["rails", "ruby", "backend"]],
    [/\bphp\b/, ["php"]],
    [/\blaravel\b/, ["laravel", "php", "backend"]],
    [/\bjava\b/, ["java"]],
    [/\bkotlin\b/, ["kotlin"]],
    [/\bspring\b/, ["spring", "java", "backend"]],
    [/\bswift\b|\bswiftui\b/, ["swift", "swiftui", "ios"]],
    [/\bios\b/, ["ios"]],
    [/\bandroid\b/, ["android"]],
    [/\bflutter\b|\bdart\b/, ["flutter", "dart"]],
    [/\bc\+\+\b|\bcpp\b/, ["cpp"]],
    [/\bc#\b|\bdotnet\b|\.net\b/, ["dotnet", "csharp"]],
    [/\belixir\b|\bphoenix\b/, ["elixir"]],

    [/\bpostgres\b|\bpostgresql\b/, ["postgres", "database", "sql"]],
    [/\bmysql\b/, ["mysql", "database", "sql"]],
    [/\bsqlite\b/, ["sqlite", "database", "sql"]],
    [/\bmongo(db)?\b/, ["mongodb", "database"]],
    [/\bredis\b/, ["redis", "database"]],
    [/\bprisma\b/, ["prisma", "database", "typescript"]],
    [/\bdrizzle\b/, ["drizzle", "database", "typescript"]],
    [/\bsqlalchemy\b/, ["sqlalchemy", "database", "python"]],
    [/\bsql\b/, ["sql", "database"]],
    [/\bgraphql\b/, ["graphql", "api"]],
    [/\bapi\b|\brest\b/, ["api"]],
    [/\bgrpc\b/, ["grpc", "api"]],

    [/\bdocker\b|\bcontainer\b/, ["docker", "devops"]],
    [/\bkubernetes\b|\bk8s\b/, ["kubernetes", "devops"]],
    [/\bterraform\b/, ["terraform", "iac", "devops"]],
    [/\bpulumi\b/, ["pulumi", "iac", "devops"]],
    [/\bansible\b/, ["ansible", "devops"]],
    [/\baws\b/, ["aws", "cloud"]],
    [/\bgcp\b|google cloud/, ["gcp", "cloud"]],
    [/\bazure\b/, ["azure", "cloud"]],
    [/\bserverless\b|\blambda\b/, ["serverless", "cloud"]],
    [/\bci\/?cd\b|\bpipeline\b/, ["ci", "devops"]],
    [/\bgithub actions?\b/, ["github-actions", "ci", "devops"]],
    [/\bdevops\b/, ["devops"]],
    [/\bcloudflare\b|\bworkers?\b/, ["cloudflare", "cloud"]],

    [/\btest(ing|s)?\b|\be2e\b/, ["testing"]],
    [/\bplaywright\b/, ["playwright", "testing", "e2e"]],
    [/\bcypress\b/, ["cypress", "testing", "e2e"]],
    [/\bvitest\b/, ["vitest", "testing"]],
    [/\bjest\b/, ["jest", "testing"]],
    [/\bplaywright\b/, ["playwright", "testing"]],

    [/\bmcp\b|model context protocol/, ["mcp"]],
    [/\bllm\b|\bgpt\b|\bclaude\b|\banthropic\b|\bopenai\b/, ["llm", "ai"]],
    [/\blangchain\b/, ["langchain", "llm", "python"]],
    [/\bagent\b/, ["agents", "ai"]],
    [/\brag\b/, ["rag", "llm"]],
    [/\bprompt\b/, ["prompting", "llm"]],

    [/\bgit\b/, ["git"]],
    [/\bsecurity\b|\bvuln\b|\bpentest\b/, ["security"]],
    [/\bperformance\b|\boptimiz/, ["performance"]],
    [/\bn8n\b/, ["n8n", "automation"]],
    [/\bnotion\b/, ["notion"]],
    [/\bstripe\b|\bpayment\b/, ["payments"]],
    [/\bpdf\b/, ["pdf", "documents"]],
    [/\b(docx|word)\b/, ["docx", "documents"]],
    [/\b(xlsx|excel|spreadsheet)\b/, ["xlsx", "documents"]],
    [/\b(pptx|powerpoint|presentation)\b/, ["pptx", "documents"]],
    [/\bseo\b/, ["seo", "marketing"]],
    [/\bmarketing\b/, ["marketing"]],
    [/\bdesign\b/, ["design"]],
];

function inferTags(name, desc) {
    const hay = `${name} ${desc}`.toLowerCase();
    const tags = new Set();
    for (const [re, ts] of TAG_RULES) {
        if (re.test(hay)) ts.forEach((t) => tags.add(t));
    }
    return [...tags];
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
let parsed = 0;
let skippedNoPath = 0;

for (const line of lines) {
    const m = entryRx.exec(line);
    if (!m) continue;
    parsed++;
    const [, name, url, descRaw] = m;
    const desc = descRaw.replace(/\s+/g, " ").trim();
    const g = parseGithubUrl(url);
    if (!g) continue;

    // We need a concrete skill path (the dir containing SKILL.md). Entries that point at a bare
    // repo root with no /tree/ subpath are ambiguous (the repo may hold many skills) — we keep
    // them only if the repo name itself looks like a single-skill repo, else skip for safety.
    let skillPath = g.path;
    if (!skillPath) {
        // Heuristic: many single-skill repos put SKILL.md at root. Mark path "" and let the
        // resolver try the root; but to avoid noise we only accept these when the link text
        // has no "owner/" prefix (i.e. it named a specific skill). Otherwise skip.
        if (name.includes("/")) {
            skippedNoPath++;
            continue;
        }
        skillPath = ".";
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
    });
}

const out = { indexVersion: 1, skills };
fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + "\n");

const tagged = skills.filter((s) => s.tags.length > 0).length;
console.error(`parsed entries: ${parsed}`);
console.error(`candidate skills written: ${skills.length}  (skipped ${skippedNoPath} ambiguous repo-root entries)`);
console.error(`with >=1 inferred tag: ${tagged} (${Math.round((tagged / skills.length) * 100)}%)`);
console.error(`-> ${outPath}`);
