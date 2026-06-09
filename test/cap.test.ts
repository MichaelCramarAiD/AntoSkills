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
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "anto-cap-"));
    });
    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    const entry = (sha: string): LockEntry => ({
        source: { type: "github", repo: "o/r", path: "skills/x", ref: "main", sha },
        integrity: "sha256-" + sha.padEnd(64, "0"),
        targets: ["claude"],
        linkType: "junction",
        installedAt: "2026-06-10T00:00:00Z",
    });

    it("counts existing locked skills toward the cap", () => {
        let lock = emptyLock();
        for (let i = 0; i < 5; i++) lock = setLockEntry(lock, `s${i}`, entry(`${i}`));
        writeLock(root, lock);
        const reread = JSON.parse(fs.readFileSync(path.join(root, "skills.lock"), "utf8"));
        expect(Object.keys(reread.skills).length).toBe(5);
    });
});
