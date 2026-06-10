/**
 * Unit tests for src/core/resolve.ts (resolveSkill + path-safety guards) and the bits of
 * src/util/gh.ts and src/core/store.ts it leans on. All network is stubbed: globalThis.fetch
 * serves the three GitHub REST shapes gh.ts speaks (commits/<ref>, git/trees/<sha>?recursive=1,
 * git/blobs/<sha>) and records every URL it is asked for, so tests can assert not just on the
 * rejection but on *when* resolveSkill bailed (fail-fast: before any blob fetch).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveSkill } from "../src/core/resolve.js";
import { splitRepo } from "../src/util/gh.js";
import { hashSkill, writeToStore, verifyStoreEntry } from "../src/core/store.js";
import type { IndexEntry, ResolvedSkill, SkillFile } from "../src/core/types.js";

const REPO = "owner/repo";
const COMMIT = "a".repeat(40);

interface StubBlobEntry {
    path: string;
    sha: string;
    size?: number;
    type?: "blob" | "tree";
}

/**
 * Build a fetch stub serving a fixed tree (and optional blob bytes) for REPO. Every URL hit is
 * recorded in `urls` so tests can prove which endpoints were (not) contacted.
 */
function makeFetch(opts: { tree: StubBlobEntry[]; blobs?: Record<string, Buffer>; truncated?: boolean }) {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: string | URL) => {
        const u = String(url);
        urls.push(u);
        const ok = (obj: unknown) => new Response(JSON.stringify(obj), { status: 200 });

        if (u.includes(`/repos/${REPO}/commits/`)) {
            return ok({ sha: COMMIT });
        }
        if (u.includes(`/repos/${REPO}/git/trees/`)) {
            return ok({
                tree: opts.tree.map((t) => ({ type: "blob", size: 10, ...t })),
                truncated: opts.truncated ?? false,
            });
        }
        const blobM = new RegExp(`/repos/${REPO}/git/blobs/([^?]+)$`).exec(u);
        if (blobM) {
            const sha = decodeURIComponent(blobM[1]!);
            const bytes = opts.blobs?.[sha] ?? Buffer.from(`content of ${sha}\n`, "utf8");
            return ok({ content: bytes.toString("base64"), encoding: "base64" });
        }
        return new Response(`unexpected ${u}`, { status: 404 });
    });
    return { fetchImpl, urls };
}

function entry(skillPath: string, id = "test-skill"): IndexEntry {
    return {
        id,
        name: id,
        description: "a test skill",
        source: { type: "github", repo: REPO, path: skillPath, ref: "main" },
        tags: [],
    };
}

function useFetch(stub: ReturnType<typeof makeFetch>): string[] {
    globalThis.fetch = stub.fetchImpl as unknown as typeof fetch;
    return stub.urls;
}

const blobUrls = (urls: string[]) => urls.filter((u) => u.includes("/git/blobs/"));

const origFetch = globalThis.fetch;
const prevHome = process.env.ANTOSKILL_HOME;
let home: string;

beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "anto-resolve-home-"));
    process.env.ANTOSKILL_HOME = home;
});

afterEach(() => {
    globalThis.fetch = origFetch;
    if (prevHome === undefined) delete process.env.ANTOSKILL_HOME;
    else process.env.ANTOSKILL_HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
    vi.restoreAllMocks();
});

describe("resolveSkill", () => {
    it("rejects when the skill path has no blobs in the tree", async () => {
        useFetch(makeFetch({ tree: [{ path: "elsewhere/file.md", sha: "b1" }] }));
        await expect(resolveSkill(entry("skills/missing"))).rejects.toThrow(/not found/);
    });

    it("rejects > 200 files under the prefix without fetching a single blob (fail-fast)", async () => {
        const tree = Array.from({ length: 201 }, (_, i) => ({ path: `skill/f${i}.md`, sha: `b${i}`, size: 10 }));
        const urls = useFetch(makeFetch({ tree }));

        await expect(resolveSkill(entry("skill"))).rejects.toThrow(/refusing/);
        // The cap must trip from tree metadata alone — no git/blobs URL ever requested.
        expect(blobUrls(urls)).toEqual([]);
    });

    it("rejects when tree sizes sum past 10 MiB, before any blob fetch", async () => {
        const tree = [
            { path: "skill/SKILL.md", sha: "b0", size: 100 },
            { path: "skill/big-a.bin", sha: "b1", size: 6 * 1024 * 1024 },
            { path: "skill/big-b.bin", sha: "b2", size: 5 * 1024 * 1024 },
        ];
        const urls = useFetch(makeFetch({ tree }));

        await expect(resolveSkill(entry("skill"))).rejects.toThrow(/exceeds/);
        expect(blobUrls(urls)).toEqual([]);
    });

    it('resolves a repo-root skill (source.path ".") with rel paths equal to tree paths', async () => {
        const tree = [
            { path: "SKILL.md", sha: "broot", size: 40 },
            { path: "scripts/run.sh", sha: "bscript", size: 10 },
        ];
        const blobs = {
            broot: Buffer.from("---\nname: rooty\ndescription: root skill\n---\nbody\n", "utf8"),
            bscript: Buffer.from("echo hi\n", "utf8"),
        };
        useFetch(makeFetch({ tree, blobs }));

        const resolved = await resolveSkill(entry("."));
        // Repo-root skills record "." (not "") so the lockfile stays unambiguous.
        expect(resolved.source.path).toBe(".");
        expect(resolved.source.sha).toBe(COMMIT);
        // rel paths are the tree paths verbatim (no prefix stripped).
        expect(resolved.files.map((f) => f.path).sort()).toEqual(["SKILL.md", "scripts/run.sh"]);
        expect(resolved.skillMd?.name).toBe("rooty");
    });

    it("marks binary blobs and round-trips their real bytes through the store", async () => {
        // PNG-ish bytes including a NUL — gh.ts treats any NUL-containing blob as binary.
        const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x00, 0x01, 0xfe, 0xff]);
        const tree = [
            { path: "skill/SKILL.md", sha: "btext", size: 30 },
            { path: "skill/img.png", sha: "bbin", size: bytes.length },
        ];
        const blobs = {
            btext: Buffer.from("---\nname: bin-demo\n---\nhello\n", "utf8"),
            bbin: bytes,
        };
        useFetch(makeFetch({ tree, blobs }));

        const resolved = await resolveSkill(entry("skill"));
        const bin = resolved.files.find((f) => f.path === "img.png")!;
        expect(bin).toBeDefined();
        expect(bin.binary).toBe(true);
        expect(bin.content).toBe("");
        expect(bin.contentBase64).toBe(bytes.toString("base64"));
        expect(bin.size).toBe(bytes.length);

        // writeToStore must materialize the REAL bytes (not the empty text content) ...
        const { dir, hashHex } = writeToStore(resolved);
        const onDisk = fs.readFileSync(path.join(dir, "img.png"));
        expect(onDisk.equals(bytes)).toBe(true);
        // ... and the on-disk entry must re-hash to the pinned integrity value.
        expect(verifyStoreEntry(hashHex)).toBe(true);
    });

    it("rejects a truncated tree listing", async () => {
        useFetch(makeFetch({ tree: [{ path: "skill/SKILL.md", sha: "b1" }], truncated: true }));
        await expect(resolveSkill(entry("skill"))).rejects.toThrow(/truncated/);
    });

    // Tree paths come from a user-swappable index/repo, so each unsafe shape must be refused
    // before it can reach path.join for store writes.
    it.each([
        ["dot-dot traversal", "skill/../../evil.md"],
        ["backslash separator", "skill/sub\\evil.md"],
        ["Windows reserved name", "skill/scripts/CON.md"],
        ["trailing-dot directory segment", "skill/notes./x.md"],
        ["trailing-dot file segment", "skill/readme.md."],
    ])("refuses unsafe rel path from the tree: %s", async (_label, treePath) => {
        useFetch(makeFetch({ tree: [{ path: treePath, sha: "bad1", size: 5 }] }));
        await expect(resolveSkill(entry("skill"))).rejects.toThrow(/unsafe file path/);
    });
});

describe("splitRepo", () => {
    it.each(["owner/name?x=1", "owner", "a/b/c"])('throws Invalid repo for "%s"', (repo) => {
        expect(() => splitRepo(repo)).toThrow(/Invalid repo/);
    });

    it("accepts a plain owner/name", () => {
        expect(splitRepo("owner/repo")).toEqual({ owner: "owner", name: "repo" });
    });
});

describe("hashSkill ordering", () => {
    const mkFile = (p: string): SkillFile => ({
        path: p,
        content: `# ${p}\nbody of ${p}\n`,
        size: Buffer.byteLength(`# ${p}\nbody of ${p}\n`),
        binary: false,
    });
    const mkSkill = (files: SkillFile[]): ResolvedSkill => ({
        id: "hash-demo",
        source: { type: "github", repo: REPO, path: ".", ref: "main", sha: COMMIT },
        files,
        skillMd: undefined,
    });

    it("is input-order independent (sorts bytewise internally, NOT localeCompare)", () => {
        // Why bytewise and not localeCompare: collation is locale-dependent. Under a Czech
        // locale (cs-CZ), "ch" is a digraph that collates AFTER "h", so localeCompare would
        // sort "checklist.md" after both "guide.md" and "hints.md" — a different file order
        // than the bytewise c < g < h, and the order feeds the hash. The same skill content
        // would then hash to different integrity values on teammates' machines with different
        // OS locales, breaking a shared, committed skills.lock. Bytewise (< / >) comparison
        // is the same on every machine.
        const ordered = ["checklist.md", "guide.md", "hints.md"].map(mkFile);
        const shuffled = [ordered[2]!, ordered[0]!, ordered[1]!];

        const a = hashSkill(mkSkill(ordered));
        const b = hashSkill(mkSkill(shuffled));
        expect(a).toBe(b);
        expect(a).toMatch(/^[0-9a-f]{64}$/);
    });
});
