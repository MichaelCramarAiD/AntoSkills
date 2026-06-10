import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Guards the shipped registry index (index/skills.json) on every CI run: schema shape,
 * unique ids, and unique *sanitized install directory names*. The last check replicates
 * installDirName() from src/core/install.ts — if two index ids sanitize to the same
 * directory name, the second install would need the hash-suffix disambiguator, and we
 * prefer the curated index to simply never collide.
 */

const INDEX_PATH = fileURLToPath(new URL("../index/skills.json", import.meta.url));

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** Mirror of installDirName() in src/core/install.ts (kept in sync by this test's intent). */
function installDirName(id: string): string {
    const safe = id
        .replace(/[^A-Za-z0-9._-]/g, "-")
        .replace(/^\.+/, "")
        .replace(/^-+|-+$/g, "");
    return safe || "skill";
}

interface IndexSkill {
    id: string;
    name: string;
    description: string;
    source: { type: string; repo: string; path: string; ref: string };
    tags?: unknown;
}

function loadIndex(): { indexVersion: unknown; skills: IndexSkill[] } {
    const raw = fs.readFileSync(INDEX_PATH, "utf8");
    return JSON.parse(raw);
}

describe("index/skills.json schema", () => {
    it("parses as JSON with a numeric indexVersion and a skills array", () => {
        const index = loadIndex();
        expect(typeof index.indexVersion).toBe("number");
        expect(Array.isArray(index.skills)).toBe(true);
        expect(index.skills.length).toBeGreaterThan(0);
    });

    it("every entry has id, name, description as non-empty strings", () => {
        for (const s of loadIndex().skills) {
            expect(typeof s.id, `id of ${JSON.stringify(s.id)}`).toBe("string");
            expect(s.id.length, `empty id`).toBeGreaterThan(0);
            expect(typeof s.name, `${s.id}: name`).toBe("string");
            expect(s.name.length, `${s.id}: empty name`).toBeGreaterThan(0);
            expect(typeof s.description, `${s.id}: description`).toBe("string");
            expect(s.description.length, `${s.id}: empty description`).toBeGreaterThan(0);
        }
    });

    it("every entry has a github source with valid repo, non-empty path and ref", () => {
        for (const s of loadIndex().skills) {
            expect(s.source, `${s.id}: missing source`).toBeTruthy();
            expect(s.source.type, `${s.id}: source.type`).toBe("github");
            expect(s.source.repo, `${s.id}: source.repo ${JSON.stringify(s.source.repo)}`).toMatch(REPO_RE);
            expect(typeof s.source.path, `${s.id}: source.path`).toBe("string");
            expect(s.source.path.length, `${s.id}: empty source.path`).toBeGreaterThan(0);
            expect(typeof s.source.ref, `${s.id}: source.ref`).toBe("string");
            expect(s.source.ref.length, `${s.id}: empty source.ref`).toBeGreaterThan(0);
        }
    });

    it("tags, when present, is an array of strings", () => {
        for (const s of loadIndex().skills) {
            if (s.tags === undefined) continue;
            expect(Array.isArray(s.tags), `${s.id}: tags is not an array`).toBe(true);
            for (const t of s.tags as unknown[]) {
                expect(typeof t, `${s.id}: non-string tag ${JSON.stringify(t)}`).toBe("string");
            }
        }
    });

    it("ids are unique", () => {
        const seen = new Set<string>();
        const dupes: string[] = [];
        for (const s of loadIndex().skills) {
            if (seen.has(s.id)) dupes.push(s.id);
            seen.add(s.id);
        }
        expect(dupes, `duplicate ids: ${dupes.join(", ")}`).toEqual([]);
    });

    it("sanitized install directory names are unique across all ids", () => {
        const byDir = new Map<string, string>();
        const collisions: string[] = [];
        for (const s of loadIndex().skills) {
            const dir = installDirName(s.id);
            const prev = byDir.get(dir);
            if (prev !== undefined) collisions.push(`${dir}: ${prev} <-> ${s.id}`);
            else byDir.set(dir, s.id);
        }
        expect(collisions, `dir-name collisions: ${collisions.join("; ")}`).toEqual([]);
    });
});
