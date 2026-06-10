import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readLock, writeLock, emptyLock, setLockEntry, removeLockEntry } from "../src/core/lock.js";
import type { LockEntry } from "../src/core/types.js";
import { LOCKFILE_VERSION } from "../src/core/types.js";

function tmpProject(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), "anto-lock-"));
}

const entry: LockEntry = {
    source: { type: "github", repo: "o/r", path: "skills/x", ref: "main", sha: "abc123" },
    integrity: "sha256-deadbeef",
    targets: ["claude", "codex"],
    linkType: "junction",
    installedAt: "2026-06-10T00:00:00Z",
};

describe("lockfile", () => {
    it("returns an empty lock when none exists", () => {
        const root = tmpProject();
        try {
            const lock = readLock(root);
            expect(lock.skills).toEqual({});
            expect(lock.lockfileVersion).toBe(LOCKFILE_VERSION);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it("round-trips through write/read with stable shape", () => {
        const root = tmpProject();
        try {
            let lock = emptyLock();
            lock = setLockEntry(lock, "x", entry);
            writeLock(root, lock);
            const read = readLock(root);
            expect(read.skills["x"]).toEqual(entry);

            // file is valid JSON ending in a newline
            const raw = fs.readFileSync(path.join(root, "skills.lock"), "utf8");
            expect(raw.endsWith("\n")).toBe(true);
            expect(() => JSON.parse(raw)).not.toThrow();
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it("removes entries", () => {
        let lock = setLockEntry(emptyLock(), "x", entry);
        lock = removeLockEntry(lock, "x");
        expect(lock.skills["x"]).toBeUndefined();
    });

    it("throws on a corrupt lockfile", () => {
        const root = tmpProject();
        try {
            fs.writeFileSync(path.join(root, "skills.lock"), "{ not json");
            expect(() => readLock(root)).toThrow(/Corrupt/);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
