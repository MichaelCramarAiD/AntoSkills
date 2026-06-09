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

describe("recommend per-repo diversity (maxPerRepo)", () => {
    // Build an index where one repo floods many same-tag skills.
    const flood: SkillIndex = {
        indexVersion: 1,
        skills: [
            ...Array.from({ length: 6 }, (_, i) =>
                ({
                    id: `mega-${i}`,
                    name: `mega-${i}`,
                    description: "x",
                    source: { type: "github", repo: "mega/repo", path: `skills/m${i}`, ref: "main" },
                    tags: ["gcp", "cloud"],
                    signals: { stars: 9999, verified: true },
                }) as IndexEntry,
            ),
            entry("small-a", ["gcp"], { stars: 50 }),
            entry("small-b", ["cloud"], { stars: 50 }),
        ],
    };
    const fp: ProjectFingerprint = { root: "/x", languages: [], frameworks: [], packageManagers: [], tags: ["gcp", "cloud"], signals: [] };

    it("limits how many entries one repo contributes to the top-N", () => {
        const recs = recommend(flood, fp, { now: NOW, limit: 4, maxPerRepo: 2 });
        const fromMega = recs.filter((r) => r.sourceRepo === "mega/repo").length;
        expect(fromMega).toBeLessThanOrEqual(2);
        // the two small-repo entries should have surfaced into the top-4
        expect(recs.some((r) => r.id === "small-a")).toBe(true);
        expect(recs.some((r) => r.id === "small-b")).toBe(true);
    });

    it("backfills from the same repo when there's nothing else to fill the limit", () => {
        const onlyMega: SkillIndex = { indexVersion: 1, skills: flood.skills.filter((s) => s.source.repo === "mega/repo") };
        const recs = recommend(onlyMega, fp, { now: NOW, limit: 5, maxPerRepo: 2 });
        // No diverse alternatives exist, so it must still return 5 (not be starved by the cap).
        expect(recs.length).toBe(5);
    });

    it("disabling the cap (maxPerRepo:0) lets one repo fill the top-N", () => {
        const recs = recommend(flood, fp, { now: NOW, limit: 4, maxPerRepo: 0 });
        const fromMega = recs.filter((r) => r.sourceRepo === "mega/repo").length;
        expect(fromMega).toBe(4);
    });
});
