import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { loadIndex, clearIndexCache } from "../src/core/registry.js";

const origFetch = globalThis.fetch;
const REMOTE = "https://example.test/index.json";

const remoteIndex = {
    indexVersion: 1,
    skills: [{ id: "remote-skill", name: "remote", description: "x", source: { type: "github", repo: "o/r", path: "p", ref: "main" }, tags: ["x"] }],
};

describe("loadIndex remote robustness", () => {
    beforeEach(() => {
        clearIndexCache();
        process.env.ANTOSKILL_INDEX_URL = REMOTE;
        // isolate the disk cache to a temp home so we don't read a real one
        process.env.ANTOSKILL_HOME = `${process.env.TEMP || "/tmp"}/anto-idx-${Math.floor(performance.now())}-${process.pid}`;
    });
    afterEach(() => {
        globalThis.fetch = origFetch;
        delete process.env.ANTOSKILL_INDEX_URL;
        delete process.env.ANTOSKILL_HOME;
        clearIndexCache();
        vi.restoreAllMocks();
    });

    it("fetches the remote index on success", async () => {
        globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(remoteIndex), { status: 200 }));
        const idx = await loadIndex();
        expect(idx.skills.some((s) => s.id === "remote-skill")).toBe(true);
    });

    it("serves from the in-memory cache on the second call (no refetch)", async () => {
        const f = vi.fn(async () => new Response(JSON.stringify(remoteIndex), { status: 200 }));
        globalThis.fetch = f;
        await loadIndex();
        await loadIndex();
        expect(f).toHaveBeenCalledTimes(1); // second call hit the memo cache
    });

    it("falls back to the bundled seed when the remote fails and no cache exists", async () => {
        globalThis.fetch = vi.fn(async () => new Response("nope", { status: 500 }));
        const idx = await loadIndex();
        // The bundled seed has Anthropic skills; remote-skill should NOT be present.
        expect(idx.skills.some((s) => s.id === "remote-skill")).toBe(false);
        expect(idx.skills.length).toBeGreaterThan(0);
    });

    it("falls back to the in-memory cache when a later fetch fails", async () => {
        let call = 0;
        globalThis.fetch = vi.fn(async () => {
            call++;
            if (call === 1) return new Response(JSON.stringify(remoteIndex), { status: 200 });
            throw new Error("network down");
        });
        await loadIndex(); // populates cache
        clearIndexCache(); // force a refetch attempt (but disk cache also exists now)
        const idx = await loadIndex();
        // Either memo (cleared) or disk cache should still yield the remote index, not seed.
        expect(idx.skills.some((s) => s.id === "remote-skill")).toBe(true);
    });
});
