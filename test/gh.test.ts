import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { resolveSha, GitHubError } from "../src/util/gh.js";

// gh.ts reads retry/timeout config at module load. The default is 2 retries (3 attempts total)
// with a 300ms*2^n backoff, so a fully-failing transient case takes ~900ms — acceptable here.

const origFetch = globalThis.fetch;

function jsonRes(body: unknown, status = 200, headers: Record<string, string> = {}) {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

describe("gh.ts retry / rate-limit handling", () => {
    beforeEach(() => {
        delete process.env.GITHUB_TOKEN;
        delete process.env.GH_TOKEN;
    });
    afterEach(() => {
        globalThis.fetch = origFetch;
        vi.restoreAllMocks();
    });

    it("retries transient 5xx then succeeds", async () => {
        let calls = 0;
        globalThis.fetch = vi.fn(async () => {
            calls++;
            if (calls < 3) return new Response("boom", { status: 503 });
            return jsonRes({ sha: "abc123" });
        });
        const sha = await resolveSha("owner/name", "main");
        expect(sha).toBe("abc123");
        expect(calls).toBe(3);
    });

    it("retries network errors then succeeds", async () => {
        let calls = 0;
        globalThis.fetch = vi.fn(async () => {
            calls++;
            if (calls < 2) throw new Error("ECONNRESET");
            return jsonRes({ sha: "def456" });
        });
        const sha = await resolveSha("owner/name", "main");
        expect(sha).toBe("def456");
        expect(calls).toBe(2);
    });

    it("does NOT retry rate-limits (403 remaining=0) — fails immediately", async () => {
        let calls = 0;
        globalThis.fetch = vi.fn(async () => {
            calls++;
            return new Response("rate limited", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
        });
        await expect(resolveSha("owner/name", "main")).rejects.toMatchObject({ isRateLimit: true });
        expect(calls).toBe(1); // no retry
    });

    it("does NOT retry a 404 (client error) — fails immediately", async () => {
        let calls = 0;
        globalThis.fetch = vi.fn(async () => {
            calls++;
            return new Response("not found", { status: 404 });
        });
        await expect(resolveSha("owner/name", "nope")).rejects.toBeInstanceOf(GitHubError);
        expect(calls).toBe(1);
    });

    it("gives up after exhausting retries on persistent 5xx", async () => {
        let calls = 0;
        globalThis.fetch = vi.fn(async () => {
            calls++;
            return new Response("down", { status: 500 });
        });
        await expect(resolveSha("owner/name", "main")).rejects.toBeInstanceOf(GitHubError);
        expect(calls).toBe(3); // 1 + 2 retries
    });
});
