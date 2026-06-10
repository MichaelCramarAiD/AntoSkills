import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { install, sync, update, listInstalled, doctor } from "../src/core/install.js";
import { clearIndexCache } from "../src/core/registry.js";

// A fetch stub serving the GitHub REST shapes (commits, git/trees, git/blobs) that gh.ts expects,
// so we can exercise sync/update end-to-end with no network. The fixture repo has two refs ("main"
// and "v2") resolving to different SHAs with different SKILL.md content, so update() can move it.
const REPO = "fixture/repo";
const origFetch = globalThis.fetch;

const REFS = {
    main: { sha: "1".repeat(40), body: "v1 body" },
    v2: { sha: "2".repeat(40), body: "v2 body" },
};

function skillFiles(body: string) {
    return { "skills/demo/SKILL.md": `---\nname: demo\ndescription: d\n---\n${body}\n` };
}

function makeFetch() {
    return vi.fn(async (url: string | URL) => {
        const u = String(url);
        const ok = (obj: unknown) => new Response(JSON.stringify(obj), { status: 200 });

        // ref -> sha
        const commitM = new RegExp(`/repos/${REPO}/commits/([^?]+)`).exec(u);
        if (commitM) {
            const ref = decodeURIComponent(commitM[1]!);
            const entry = (REFS as Record<string, { sha: string }>)[ref] ?? Object.values(REFS).find((r) => r.sha === ref);
            if (!entry) return new Response("no ref", { status: 404 });
            return ok({ sha: entry.sha });
        }
        // tree at sha
        const treeM = new RegExp(`/repos/${REPO}/git/trees/([^?]+)`).exec(u);
        if (treeM) {
            const sha = treeM[1]!;
            const ref = Object.values(REFS).find((r) => r.sha === sha)!;
            const files = skillFiles(ref.body);
            const tree = Object.entries(files).map(([p], i) => ({ path: p, type: "blob", sha: `${sha}-blob${i}`, size: 40 }));
            return ok({ tree, truncated: false });
        }
        // blob
        const blobM = new RegExp(`/repos/${REPO}/git/blobs/([^?]+)`).exec(u);
        if (blobM) {
            const blobSha = blobM[1]!;
            const sha = blobSha.split("-blob")[0]!;
            const ref = Object.values(REFS).find((r) => r.sha === sha)!;
            const content = Object.values(skillFiles(ref.body))[0]!;
            return ok({ content: Buffer.from(content, "utf8").toString("base64"), encoding: "base64" });
        }
        return new Response("unexpected " + u, { status: 500 });
    });
}

let home: string;
let proj: string;
const prevHome = process.env.ANTOSKILL_HOME;
const prevIdx = process.env.ANTOSKILL_INDEX_URL;

beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "anto-su-home-"));
    proj = fs.mkdtempSync(path.join(os.tmpdir(), "anto-su-proj-"));
    process.env.ANTOSKILL_HOME = home;
    fs.mkdirSync(path.join(proj, ".claude"), { recursive: true });
    const idxPath = path.join(home, "index.json");
    fs.writeFileSync(
        idxPath,
        JSON.stringify({
            indexVersion: 1,
            skills: [{ id: "demo", name: "demo", description: "d", source: { type: "github", repo: REPO, path: "skills/demo", ref: "main" }, tags: ["typescript"], signals: {} }],
        }),
    );
    process.env.ANTOSKILL_INDEX_URL = idxPath;
    clearIndexCache();
    globalThis.fetch = makeFetch() as unknown as typeof fetch;
});

afterEach(() => {
    globalThis.fetch = origFetch;
    if (prevHome === undefined) delete process.env.ANTOSKILL_HOME; else process.env.ANTOSKILL_HOME = prevHome;
    if (prevIdx === undefined) delete process.env.ANTOSKILL_INDEX_URL; else process.env.ANTOSKILL_INDEX_URL = prevIdx;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(proj, { recursive: true, force: true });
    vi.restoreAllMocks();
});

const through = () => path.join(proj, ".claude", "skills", "demo", "SKILL.md");

describe("sync", () => {
    it("rebuilds links from the lockfile when they're missing", async () => {
        await install({ projectRoot: proj, skills: [{ id: "demo" }], targets: ["claude"] });
        // Delete the materialized link but keep the lockfile + store.
        fs.rmSync(path.join(proj, ".claude", "skills", "demo"), { recursive: true, force: true });
        expect(fs.existsSync(through())).toBe(false);

        const r = await sync({ projectRoot: proj });
        expect(r.results[0]!.status).toBe("ok");
        expect(fs.existsSync(through())).toBe(true);
    });

    it("refetches the pinned SHA into the store when the store is wiped", async () => {
        await install({ projectRoot: proj, skills: [{ id: "demo" }], targets: ["claude"] });
        fs.rmSync(path.join(home, "store"), { recursive: true, force: true });

        const r = await sync({ projectRoot: proj });
        expect(r.results[0]!.status).toBe("refetched");
        expect(fs.existsSync(through())).toBe(true);
        // doctor should be clean after a refetch sync
        expect(doctor(proj).issues.length).toBe(0);
    });
});

describe("update", () => {
    it("moves an installed skill to a newer ref and re-pins the SHA", async () => {
        await install({ projectRoot: proj, skills: [{ id: "demo" }], targets: ["claude"] });
        const before = listInstalled(proj).installed[0]!.sha;
        expect(before).toBe(REFS.main.sha);

        const r = await update({ projectRoot: proj, id: "demo", toRef: "v2" });
        expect(r.outcome.status).toBe("installed");
        expect(r.outcome.sha).toBe(REFS.v2.sha);

        const after = listInstalled(proj).installed[0]!.sha;
        expect(after).toBe(REFS.v2.sha);
        // The materialized content reflects v2.
        expect(fs.readFileSync(through(), "utf8")).toContain("v2 body");
    });

    it("errors when updating a skill that isn't installed", async () => {
        const r = await update({ projectRoot: proj, id: "demo", toRef: "v2" });
        expect(r.outcome.status).toBe("error");
        expect(r.outcome.reason).toMatch(/not installed/);
    });
});
