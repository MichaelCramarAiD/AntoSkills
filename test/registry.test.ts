import { describe, it, expect } from "vitest";
import { recommend, scoreEntry, findEntry } from "../src/core/registry.js";
import type { IndexEntry, ProjectFingerprint, SkillIndex } from "../src/core/types.js";

const NOW = Date.parse("2026-06-10T00:00:00Z");

function entry(id: string, tags: string[], signals?: IndexEntry["signals"]): IndexEntry {
    return {
        id,
        name: id,
        description: id,
        source: { type: "github", repo: "o/r", path: `skills/${id}`, ref: "main" },
        tags,
        signals,
    };
}

const index: SkillIndex = {
    indexVersion: 1,
    skills: [
        entry("react-testing", ["react", "vitest"], { stars: 1200, lastCommit: "2026-06-01T00:00:00Z", hasTests: true, verified: true }),
        entry("python-fastapi", ["fastapi", "python"], { stars: 50, lastCommit: "2024-01-01T00:00:00Z" }),
        entry("generic-git", ["git"], { stars: 10 }),
    ],
};

const reactFp: ProjectFingerprint = {
    root: "/x",
    languages: ["typescript"],
    frameworks: ["react"],
    packageManagers: ["npm"],
    tags: ["react", "vitest", "typescript"],
    signals: [],
};

describe("scoreEntry", () => {
    it("scores a full tag + signal match near the top", () => {
        const { score, whyMatched } = scoreEntry(index.skills[0]!, new Set(reactFp.tags), NOW);
        expect(whyMatched.sort()).toEqual(["react", "vitest"]);
        expect(score).toBeGreaterThan(70);
    });

    it("gives recent, verified, tested skills a higher score than stale ones", () => {
        const fresh = scoreEntry(index.skills[0]!, new Set(reactFp.tags), NOW).score;
        const stale = scoreEntry(index.skills[1]!, new Set(["fastapi", "python"]), NOW).score;
        expect(fresh).toBeGreaterThan(stale);
    });
});

describe("recommend", () => {
    it("ranks matching skills first and drops zero-overlap entries", () => {
        const recs = recommend(index, reactFp, { now: NOW });
        expect(recs[0]!.id).toBe("react-testing");
        expect(recs.find((r) => r.id === "python-fastapi")).toBeUndefined();
        expect(recs.find((r) => r.id === "generic-git")).toBeUndefined();
    });

    it("flags already-installed skills and can exclude them", () => {
        const installed = new Set(["react-testing"]);
        const excluded = recommend(index, reactFp, { now: NOW, installedIds: installed });
        expect(excluded.find((r) => r.id === "react-testing")).toBeUndefined();

        const included = recommend(index, reactFp, { now: NOW, installedIds: installed, includeInstalled: true });
        expect(included.find((r) => r.id === "react-testing")?.alreadyInstalled).toBe(true);
    });

    it("falls back to quality ranking when the fingerprint is empty", () => {
        const emptyFp: ProjectFingerprint = { ...reactFp, tags: [], frameworks: [], languages: [] };
        const recs = recommend(index, emptyFp, { now: NOW });
        // all entries surface; the most-starred/recent/verified wins
        expect(recs.length).toBe(3);
        expect(recs[0]!.id).toBe("react-testing");
    });

    it("respects the limit", () => {
        const recs = recommend(index, { ...reactFp, tags: [], frameworks: [], languages: [] }, { now: NOW, limit: 2 });
        expect(recs.length).toBe(2);
    });
});

describe("findEntry (allow-list lookup)", () => {
    it("finds by id and returns undefined for unknown ids", () => {
        expect(findEntry(index, "react-testing")?.id).toBe("react-testing");
        expect(findEntry(index, "https://evil.example/x")).toBeUndefined();
    });
});
