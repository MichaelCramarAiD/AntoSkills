import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { maxInstalled, DEFAULT_MAX_INSTALLED } from "../src/core/types.js";
import { emptyLock, setLockEntry, writeLock } from "../src/core/lock.js";
import type { LockEntry } from "../src/core/types.js";

describe("maxInstalled (install cap config)", () => {
    const prev = process.env.ANTOSKILL_MAX_INSTALL;
    afterEach(() => {
        if (prev === undefined) delete process.env.ANTOSKILL_MAX_INSTALL;
        else process.env.ANTOSKILL_MAX_INSTALL = prev;
    });

    it("defaults when env is unset", () => {
        delete process.env.ANTOSKILL_MAX_INSTALL;
        expect(maxInstalled()).toBe(DEFAULT_MAX_INSTALLED);
    });

    it("honors a valid override", () => {
        process.env.ANTOSKILL_MAX_INSTALL = "3";
        expect(maxInstalled()).toBe(3);
    });

    it("ignores garbage / non-positive values", () => {
        process.env.ANTOSKILL_MAX_INSTALL = "abc";
        expect(maxInstalled()).toBe(DEFAULT_MAX_INSTALLED);
        process.env.ANTOSKILL_MAX_INSTALL = "0";
        expect(maxInstalled()).toBe(DEFAULT_MAX_INSTALLED);
        process.env.ANTOSKILL_MAX_INSTALL = "-5";
        expect(maxInstalled()).toBe(DEFAULT_MAX_INSTALLED);
    });
});

// install()'s cap enforcement is integration-tested in the offline smoke test (it needs the
// fetch stub + store). Here we just lock the cap math down via the helper above; the smoke
// test asserts that install() actually refuses when over the cap.

describe("cap arithmetic sanity", () => {
    let root: string;
    const prevCap = process.env.ANTOSKILL_MAX_INSTALL;
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "anto-cap-"));
        delete process.env.ANTOSKILL_MAX_INSTALL; // start each test from the default cap
    });
    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
        if (prevCap === undefined) delete process.env.ANTOSKILL_MAX_INSTALL;
        else process.env.ANTOSKILL_MAX_INSTALL = prevCap;
    });

    const entry = (sha: string): LockEntry => ({
        source: { type: "github", repo: "o/r", path: "skills/x", ref: "main", sha },
        integrity: "sha256-" + sha.padEnd(64, "0"),
        targets: ["claude"],
        linkType: "junction",
        installedAt: "2026-06-10T00:00:00Z",
    });

    /** Write a lock with `n` skills and read back how many install() would see. */
    const lockWithN = (n: number): number => {
        let lock = emptyLock();
        for (let i = 0; i < n; i++) lock = setLockEntry(lock, `s${i}`, entry(`${i}`));
        writeLock(root, lock);
        const reread = JSON.parse(fs.readFileSync(path.join(root, "skills.lock"), "utf8"));
        return Object.keys(reread.skills).length;
    };

    /** The exact overflow predicate install() uses: refuse when existing + uniqueNew > cap. */
    const wouldOverflow = (existing: number, uniqueNew: number): boolean =>
        existing + uniqueNew > maxInstalled();

    it("counts existing locked skills toward the cap", () => {
        const existing = lockWithN(5);
        expect(existing).toBe(5);

        // Default cap (env unset) is exactly 8: 5 existing leaves room for exactly 3 new ids.
        expect(DEFAULT_MAX_INSTALLED).toBe(8);
        expect(maxInstalled()).toBe(8);
        expect(wouldOverflow(existing, 3)).toBe(false); // 5 + 3 === 8 — at the cap, allowed
        expect(wouldOverflow(existing, 4)).toBe(true); // 5 + 4 === 9 — refused
        // install()'s "install at most N more" hint: max(0, cap - existing).
        expect(Math.max(0, maxInstalled() - existing)).toBe(3);
    });

    it("honors an ANTOSKILL_MAX_INSTALL override in the cap arithmetic", () => {
        const existing = lockWithN(5);

        process.env.ANTOSKILL_MAX_INSTALL = "5";
        expect(maxInstalled()).toBe(5);
        expect(wouldOverflow(existing, 1)).toBe(true); // already at the tightened cap
        expect(Math.max(0, maxInstalled() - existing)).toBe(0);

        process.env.ANTOSKILL_MAX_INSTALL = "12";
        expect(maxInstalled()).toBe(12);
        expect(wouldOverflow(existing, 7)).toBe(false); // 5 + 7 === 12 — allowed
        expect(wouldOverflow(existing, 8)).toBe(true);
    });

    it("falls back to the default cap on invalid env values", () => {
        const existing = lockWithN(5);

        for (const bad of ["not-a-number", "0", "-3", ""]) {
            process.env.ANTOSKILL_MAX_INSTALL = bad;
            expect(maxInstalled()).toBe(DEFAULT_MAX_INSTALLED);
            expect(maxInstalled()).toBe(8);
            expect(wouldOverflow(existing, 3)).toBe(false);
            expect(wouldOverflow(existing, 4)).toBe(true);
        }
    });
});
