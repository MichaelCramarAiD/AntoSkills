import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { install, sync, doctor, listInstalled } from "../src/core/install.js";
import { clearIndexCache } from "../src/core/registry.js";
import { storeHas, hashFromIntegrity } from "../src/core/store.js";

// Drives every doctor()/sync() failure branch in src/core/install.ts: store tamper, store
// wipe + refetch, missing link, stale-link drift, copy-mode drift, and a supply-chain tamper
// where the pinned SHA suddenly serves different bytes on refetch.

const REPO = "fixture/repo";
const origFetch = globalThis.fetch;
const isWin = process.platform === "win32";

// `body` is deliberately mutable: the supply-chain test swaps the content served for the SAME
// pinned sha to simulate a tampered upstream. beforeEach resets it.
const REFS = {
    main: { sha: "1".repeat(40), body: "v1 body" },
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
        // blob — content is looked up at request time, so mutating REFS changes what the
        // "registry" serves for an unchanged blob sha.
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
    REFS.main.body = "v1 body";
    home = fs.mkdtempSync(path.join(os.tmpdir(), "anto-dd-home-"));
    proj = fs.mkdtempSync(path.join(os.tmpdir(), "anto-dd-proj-"));
    process.env.ANTOSKILL_HOME = home;
    fs.mkdirSync(path.join(proj, ".claude"), { recursive: true });
    // Anchor findProjectRoot at the temp dir regardless of what lives above os.tmpdir().
    fs.writeFileSync(path.join(proj, "package.json"), "{}");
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

const linkPath = () => path.join(proj, ".claude", "skills", "demo");
const through = () => path.join(linkPath(), "SKILL.md");

async function installDemo(linkMode?: "copy") {
    const r = await install({
        projectRoot: proj,
        skills: [{ id: "demo" }],
        targets: ["claude"],
        ...(linkMode ? { linkMode } : {}),
    });
    expect(r.results[0]!.status).toBe("installed");
}

function installedHex(): string {
    return hashFromIntegrity(listInstalled(proj).installed[0]!.integrity);
}

function storeEntryDir(hex: string): string {
    return path.join(home, "store", hex);
}

/** Remove just the link node at the skill's path (junction/symlink first, real dir as last resort). */
function removeLinkNode(): void {
    const lp = linkPath();
    try {
        fs.rmSync(lp, { force: true });
    } catch {
        try {
            fs.rmdirSync(lp);
        } catch {
            fs.rmSync(lp, { recursive: true, force: true });
        }
    }
}

describe("doctor + sync failure branches", () => {
    it("flags a tampered store entry and sync({verify:true}) errors on it", async () => {
        await installDemo();
        const hex = installedHex();
        fs.appendFileSync(path.join(storeEntryDir(hex), "SKILL.md"), "tampered");

        expect(doctor(proj).issues.join("\n")).toMatch(/store integrity mismatch for "demo"/);

        const r = await sync({ projectRoot: proj, verify: true });
        expect(r.results[0]!.status).toBe("error");
        expect(r.results[0]!.reason).toMatch(/store integrity verification failed/);
    });

    it("flags a missing store entry; sync refetches it and the link works again", async () => {
        await installDemo();
        const hex = installedHex();
        fs.rmSync(storeEntryDir(hex), { recursive: true, force: true });

        expect(doctor(proj).issues.join("\n")).toMatch(/store missing for "demo"/);

        const r = await sync({ projectRoot: proj });
        expect(r.results[0]!.status).toBe("refetched");
        expect(fs.readFileSync(through(), "utf8")).toContain("v1 body");
        // Fully healed: store restored, link re-pointed.
        expect(doctor(proj).issues).toEqual([]);
    });

    it("flags a missing link", async () => {
        await installDemo();
        fs.rmSync(linkPath(), { recursive: true, force: true });
        expect(fs.existsSync(linkPath())).toBe(false);

        expect(doctor(proj).issues.join("\n")).toMatch(/link missing for "demo" in claude/);
    });

    it("flags a link re-pointed at a stale store entry", async () => {
        await installDemo();

        // A second, plausible-looking store entry the link gets hijacked to.
        const fake = path.join(home, "store", "f".repeat(64));
        fs.mkdirSync(fake, { recursive: true });
        fs.writeFileSync(path.join(fake, "SKILL.md"), "imposter");

        removeLinkNode();
        fs.symlinkSync(fake, linkPath(), isWin ? "junction" : "dir");

        expect(doctor(proj).issues.join("\n")).toMatch(/points at a stale store entry/);
    });

    it("flags copy-mode drift when the copied dir is edited", async () => {
        await installDemo("copy");
        expect(listInstalled(proj).installed[0]!.linkType).toBe("copy");

        fs.appendFileSync(through(), "local edit");

        expect(doctor(proj).issues.join("\n")).toMatch(/has drifted from its pinned content/);
    });

    it("refuses a tampered refetch (integrity mismatch) and does not write the store", async () => {
        await installDemo();
        const hex = installedHex();

        // Wipe the store AND tamper what the upstream serves for the same pinned sha.
        fs.rmSync(path.join(home, "store"), { recursive: true, force: true });
        REFS.main.body = "evil body";

        const r = await sync({ projectRoot: proj });
        expect(r.results[0]!.status).toBe("error");
        expect(r.results[0]!.reason).toMatch(/integrity mismatch on refetch/);
        expect(storeHas(hex)).toBe(false);
    });
});
