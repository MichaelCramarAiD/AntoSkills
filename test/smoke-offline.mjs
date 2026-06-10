// Offline end-to-end smoke test: stubs global fetch to serve a local fixture skill through the
// exact GitHub REST shapes gh.ts expects (commits, git/trees, git/blobs). This exercises the
// full resolve -> scan -> store -> link -> lock -> sync -> remove lifecycle for real, with no
// network and no rate limits. (A separate live run can be done when the GitHub API budget is up.)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// ---- fixture skill content ----
const FIXTURE_REPO = "antoskill/fixture";
const FIXTURE_SHA = "a".repeat(40);
const FILES = {
    "engineering/skills/demo/SKILL.md": "---\nname: demo\ndescription: A demo skill.\n---\nDo the thing.\n",
    "engineering/skills/demo/scripts/run.sh": "#!/bin/bash\necho hello\n",
    "engineering/skills/demo/references/notes.md": "Some notes.\n",
    "engineering/skills/demo2/SKILL.md": "---\nname: demo2\ndescription: A second demo skill.\n---\nDo another thing.\n",
    // Two skills whose source paths share the SAME last segment ("code-review") but are different
    // skills — used to prove install uses the unique id as the directory name (no collision).
    "vendora/code-review/SKILL.md": "---\nname: code-review\ndescription: Vendor A review.\n---\nA reviews.\n",
    "vendorb/code-review/SKILL.md": "---\nname: code-review\ndescription: Vendor B review.\n---\nB reviews.\n",
};
// blob sha -> content (sha values are arbitrary but must be stable + unique)
const BLOBS = {};
const TREE = Object.entries(FILES).map(([p, content], i) => {
    const sha = `b${i}`.padEnd(40, "0");
    BLOBS[sha] = content;
    return { path: p, type: "blob", sha, size: Buffer.byteLength(content) };
});

function jsonResponse(obj) {
    return new Response(JSON.stringify(obj), { status: 200, headers: { "content-type": "application/json" } });
}

// Install the fetch stub BEFORE importing the core (core reads global fetch at call time, so
// order is not strictly required, but this is tidy).
globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes(`/repos/${FIXTURE_REPO}/commits/`)) {
        return jsonResponse({ sha: FIXTURE_SHA });
    }
    if (u.includes(`/repos/${FIXTURE_REPO}/git/trees/`)) {
        return jsonResponse({ tree: TREE, truncated: false });
    }
    const blobMatch = /\/git\/blobs\/([^?]+)/.exec(u);
    if (blobMatch) {
        const sha = blobMatch[1];
        const content = BLOBS[sha];
        if (content === undefined) return new Response("not found", { status: 404 });
        return jsonResponse({ content: Buffer.from(content, "utf8").toString("base64"), encoding: "base64" });
    }
    // Local index file fetch shouldn't hit here (we override via ANTOSKILL_INDEX_URL as a path).
    return new Response("unexpected url: " + u, { status: 500 });
};

const home = fs.mkdtempSync(path.join(os.tmpdir(), "anto-smoke2-home-"));
const proj = fs.mkdtempSync(path.join(os.tmpdir(), "anto-smoke2-proj-"));
process.env.ANTOSKILL_HOME = home;

// A local index pointing at the fixture skill.
const idxPath = path.join(home, "index.json");
fs.writeFileSync(
    idxPath,
    JSON.stringify({
        indexVersion: 1,
        skills: [
            {
                id: "demo",
                name: "demo",
                description: "A demo skill.",
                source: { type: "github", repo: FIXTURE_REPO, path: "engineering/skills/demo", ref: "main" },
                tags: ["typescript", "vitest"],
                signals: { stars: 100, hasTests: true },
            },
            {
                id: "demo2",
                name: "demo2",
                description: "A second demo skill.",
                source: { type: "github", repo: FIXTURE_REPO, path: "engineering/skills/demo2", ref: "main" },
                tags: ["python"],
                signals: { stars: 80 },
            },
            {
                id: "review-a",
                name: "code-review",
                description: "Vendor A review.",
                source: { type: "github", repo: FIXTURE_REPO, path: "vendora/code-review", ref: "main" },
                tags: ["typescript"],
                signals: { stars: 70 },
            },
            {
                id: "review-b",
                name: "code-review",
                description: "Vendor B review.",
                source: { type: "github", repo: FIXTURE_REPO, path: "vendorb/code-review", ref: "main" },
                tags: ["typescript"],
                signals: { stars: 70 },
            },
        ],
    }),
);
process.env.ANTOSKILL_INDEX_URL = idxPath;

fs.writeFileSync(path.join(proj, "package.json"), JSON.stringify({ name: "smoke", dependencies: { typescript: "^5", vitest: "^2" } }));
fs.mkdirSync(path.join(proj, ".claude"), { recursive: true });

const { recommendForProject, previewSkill, install, listInstalled, sync, remove, doctor, defineProfile, activateProfile, listProfiles } = await import("../dist/core/install.js");

function hr(t) { console.log("\n=== " + t + " ==="); }
let failed = false;
function check(cond, msg) { if (!cond) { failed = true; console.log("  ✗ " + msg); } else { console.log("  ✓ " + msg); } }

try {
    hr("detect + recommend");
    const rec = await recommendForProject({ projectRoot: proj });
    console.log("tags:", rec.fingerprint.tags.join(", "), "| candidates:", rec.candidates.map((c) => c.id + "(" + c.score + ")").join(", "));
    check(rec.candidates.some((c) => c.id === "demo"), "demo recommended");

    hr("preview");
    const pv = await previewSkill("demo");
    console.log("sha:", pv.sha.slice(0, 10), "| files:", pv.files.length, "| scripts:", pv.scripts.join(","), "| risk:", pv.scan.riskScore);
    check(pv.sha === FIXTURE_SHA, "preview pinned the resolved SHA");
    check(pv.files.length === 3, "preview fetched all 3 files");
    check(pv.scripts.includes("scripts/run.sh"), "script detected");

    hr("install");
    const inst = await install({ projectRoot: proj, skills: [{ id: "demo" }], targets: ["claude"] });
    const r0 = inst.results[0];
    console.log("status:", r0.status, "| sha:", r0.sha?.slice(0, 10), "| link:", r0.linkType);
    check(r0.status === "installed", "installed (low-risk skill, no ack needed)");
    const through = path.join(proj, ".claude", "skills", "demo", "SKILL.md");
    check(fs.existsSync(through), "SKILL.md reachable through link/copy");
    check(fs.existsSync(path.join(proj, ".claude", "skills", "demo", "scripts", "run.sh")), "nested script materialized");
    const lock = JSON.parse(fs.readFileSync(path.join(proj, "skills.lock"), "utf8"));
    check(lock.skills.demo.source.sha === FIXTURE_SHA, "lock pins the SHA");
    check(/^sha256-[0-9a-f]{64}$/.test(lock.skills.demo.integrity), "lock records a content hash");
    check(fs.existsSync(path.join(proj, ".claude", "skills", ".gitignore")), "scoped .gitignore written");

    hr("allow-list enforcement");
    const bad = await install({ projectRoot: proj, skills: [{ id: "not-in-index" }], targets: ["claude"] });
    check(bad.results[0].status === "error" && /not in the skills index/.test(bad.results[0].reason), "unknown id rejected (allow-list)");

    hr("name collision (different ids, same path last-segment)");
    const coll = await install({ projectRoot: proj, skills: [{ id: "review-a" }, { id: "review-b" }], targets: ["claude"], allowOverflow: true });
    check(coll.results.every((r) => r.status === "installed"), "both colliding skills installed");
    const dirA = path.join(proj, ".claude", "skills", "review-a", "SKILL.md");
    const dirB = path.join(proj, ".claude", "skills", "review-b", "SKILL.md");
    check(fs.existsSync(dirA) && fs.existsSync(dirB), "each lands in its own id-named directory");
    check(fs.readFileSync(dirA, "utf8").includes("Vendor A") && fs.readFileSync(dirB, "utf8").includes("Vendor B"), "no clobber — each dir has its own content");
    // Removing one must not affect the other.
    await remove(proj, "review-a");
    check(!fs.existsSync(dirA) && fs.existsSync(dirB), "removing one colliding skill leaves the other intact");
    await remove(proj, "review-b");

    hr("install cap (token-budget guard)");
    // Cap the project at 1 skill; demo is already installed, so any new id must be refused.
    process.env.ANTOSKILL_MAX_INSTALL = "1";
    const overCap = await install({ projectRoot: proj, skills: [{ id: "demo2-fake" }], targets: ["claude"] });
    check(overCap.results[0].status === "refused" && /cap/i.test(overCap.results[0].reason), "install refused when over cap");
    // allowOverflow bypasses it (still fails for a fake id, but with a DIFFERENT reason — not the cap).
    const bypass = await install({ projectRoot: proj, skills: [{ id: "not-in-index" }], targets: ["claude"], allowOverflow: true });
    check(bypass.results[0].status === "error" && !/cap/i.test(bypass.results[0].reason || ""), "allowOverflow bypasses the cap (fails later on allow-list, not cap)");
    delete process.env.ANTOSKILL_MAX_INSTALL;

    hr("list_installed");
    const li = listInstalled(proj);
    console.log(li.installed.map((s) => s.id + "@" + s.sha.slice(0, 8) + " (" + s.linkType + ")").join("\n"));
    check(li.installed.length === 1, "one skill listed");

    hr("profiles: define + activate + switch (token-saving)");
    // Currently 'demo' is installed. Define two profiles and switch between them.
    await defineProfile({ projectRoot: proj, name: "groupA", skillIds: ["demo"] });
    const dp = await defineProfile({ projectRoot: proj, name: "groupB", skillIds: ["demo2"] });
    check(dp.unknownIds.length === 0, "define_profile accepts known ids");
    const lp = listProfiles(proj);
    check(lp.profiles.length === 2, "two profiles defined");

    // Activate groupB: should install demo2 and REMOVE demo (switching the installed set).
    const act = await activateProfile({ projectRoot: proj, name: "groupB" });
    check(act.installed.some((x) => x.id === "demo2" && x.status === "installed"), "activate installs the profile's skill (demo2)");
    check(act.removed.includes("demo"), "activate removes skills not in the profile (demo)");
    const afterB = listInstalled(proj).installed.map((s) => s.id);
    check(afterB.length === 1 && afterB[0] === "demo2", "installed set is exactly the active profile");
    check(listProfiles(proj).active === "groupB", "active profile recorded");
    check(!fs.existsSync(path.join(proj, ".claude", "skills", "demo", "SKILL.md")), "removed skill's files are gone");
    check(fs.existsSync(path.join(proj, ".claude", "skills", "demo2", "SKILL.md")), "activated skill's files are present");

    // Switch back to groupA.
    await activateProfile({ projectRoot: proj, name: "groupA" });
    const afterA = listInstalled(proj).installed.map((s) => s.id);
    check(afterA.length === 1 && afterA[0] === "demo", "switching back swaps the installed set again");

    // Atomicity: activating a profile that contains an UNINSTALLABLE skill must abort and leave
    // the previously-active set (demo) untouched — never empty/half-set.
    await defineProfile({ projectRoot: proj, name: "broken", skillIds: ["review-a", "not-in-index"] });
    const brokenAct = await activateProfile({ projectRoot: proj, name: "broken" });
    check(brokenAct.removed.length === 0, "failed activation removes nothing");
    check(/aborted/i.test(brokenAct.note || ""), "failed activation reports an abort");
    const afterBroken = listInstalled(proj).installed.map((s) => s.id);
    check(afterBroken.includes("demo"), "previously-active skill survives a failed activation");
    // Clean up the partial install of review-a so later steps are tidy.
    if (afterBroken.includes("review-a")) await remove(proj, "review-a");

    hr("sync (store warm)");
    const sy = await sync({ projectRoot: proj });
    console.log(sy.results.map((r) => r.id + ":" + r.status).join(", "));
    check(sy.results.every((r) => r.status === "ok" || r.status === "refetched"), "sync clean");

    hr("sync after store wipe (refetch path)");
    fs.rmSync(home + "/store", { recursive: true, force: true });
    const sy2 = await sync({ projectRoot: proj });
    console.log(sy2.results.map((r) => r.id + ":" + r.status).join(", "));
    check(sy2.results.every((r) => r.status === "refetched" || r.status === "ok"), "sync refetched pinned SHA into store");
    check(fs.existsSync(through), "link restored after refetch");

    hr("doctor");
    const dr = doctor(proj);
    console.log("locked:", dr.lockCount, "| issues:", dr.issues.length ? dr.issues.join("; ") : "none");
    check(dr.issues.length === 0, "doctor clean");

    hr("remove");
    const rm = await remove(proj, "demo");
    check(rm.outcome.status === "removed" && !fs.existsSync(through), "removed + link gone");
    check(Object.keys(JSON.parse(fs.readFileSync(path.join(proj, "skills.lock"), "utf8")).skills).length === 0, "lock emptied");

    console.log("\n" + (failed ? "SMOKE: FAILURES ABOVE ✗" : "SMOKE: ALL STEPS PASSED ✓"));
    process.exitCode = failed ? 1 : 0;
} finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(proj, { recursive: true, force: true });
}
