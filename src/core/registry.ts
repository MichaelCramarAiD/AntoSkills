/**
 * The skills index + scoring.
 *
 * The index is a list of *pointers* (IndexEntry) to skills in upstream repos. antoskill ships a
 * bundled seed index; ANTOSKILL_INDEX_URL overrides it with a remote (hosted) index. The model
 * may only install ids that appear here — this is the source allow-list.
 *
 * Scoring blends fingerprint match with quality signals. Weights are explicit on purpose: this
 * is antoskill's differentiation, and tuning them should be a one-line change.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { antoskillHome, ensureDir, normalizeInputPath, writeFileAtomic } from "../util/paths.js";
import type { IndexEntry, ProjectFingerprint, QualitySignals, Recommendation, SkillIndex } from "./types.js";

/** Scoring weights (sum need not be 1; the score is normalized to 0–100 at the end). */
export const WEIGHTS = {
    /** How well the skill's tags overlap the project fingerprint. The dominant signal. */
    tagMatch: 0.55,
    /** Popularity (log-scaled stars). */
    stars: 0.15,
    /** Recency of last commit. */
    recency: 0.15,
    /** Ships tests. */
    hasTests: 0.1,
    /** Verified publisher. */
    verified: 0.05,
} as const;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Locate the bundled seed index relative to the built/dev module. */
function seedIndexPath(): string {
    // dist/core/registry.js -> ../../index/skills.json ; src/core/registry.ts -> ../../index/skills.json
    return path.resolve(__dirname, "..", "..", "index", "skills.json");
}

/** Remote-index robustness tunables (overridable via env). */
const INDEX_FETCH_TIMEOUT_MS = Number.parseInt(process.env.ANTOSKILL_INDEX_TIMEOUT_MS ?? "10000", 10);
const INDEX_CACHE_TTL_MS = Number.parseInt(process.env.ANTOSKILL_INDEX_TTL_MS ?? "900000", 10); // 15 min

/** In-memory cache for the current process, keyed by the URL that produced it. */
let memoCache: { at: number; url: string; index: SkillIndex } | null = null;

/** On-disk cache of the last successfully-fetched remote index (survives across runs). */
function indexCachePath(): string {
    return path.join(antoskillHome(), "index-cache.json");
}

/** Disk cache document — the source URL is recorded so a cache from URL A never serves URL B. */
interface DiskCache {
    url: string;
    savedAt: string;
    index: SkillIndex;
}

function readDiskCache(url: string): DiskCache | null {
    try {
        const data = JSON.parse(fs.readFileSync(indexCachePath(), "utf8")) as Partial<DiskCache>;
        // Legacy/foreign cache shapes (or a cache from a different URL) are ignored.
        if (!data || typeof data.url !== "string" || data.url !== url || !data.index) return null;
        return { url: data.url, savedAt: data.savedAt ?? "", index: validateIndex(data.index) };
    } catch {
        return null;
    }
}

function writeDiskCache(url: string, index: SkillIndex): void {
    try {
        ensureDir(antoskillHome());
        const doc: DiskCache = { url, savedAt: new Date().toISOString(), index };
        writeFileAtomic(indexCachePath(), JSON.stringify(doc));
    } catch {
        /* cache write is best-effort */
    }
}

async function fetchRemoteIndex(url: string): Promise<SkillIndex> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), INDEX_FETCH_TIMEOUT_MS);
    try {
        const res = await fetch(url, { headers: { "User-Agent": "antoskill" }, signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return validateIndex(await res.json());
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Load the index, in priority order:
 *   1. ANTOSKILL_INDEX_URL — remote (with timeout) or a local file path.
 *      On remote success: cache in memory (TTL) and on disk.
 *      On remote failure: fall back to the in-memory cache, then the disk cache, then the seed —
 *      so a flaky/slow index URL never hard-fails recommend.
 *   2. The bundled seed index.
 */
export async function loadIndex(): Promise<SkillIndex> {
    const url = process.env.ANTOSKILL_INDEX_URL;

    if (url && /^https?:\/\//.test(url)) {
        // Serve from the in-memory cache only if it's fresh AND came from the same URL.
        if (memoCache && memoCache.url === url && Date.now() - memoCache.at < INDEX_CACHE_TTL_MS) {
            return memoCache.index;
        }
        try {
            const index = await fetchRemoteIndex(url);
            memoCache = { at: Date.now(), url, index };
            writeDiskCache(url, index);
            return index;
        } catch (err) {
            // Remote failed — degrade gracefully rather than break recommend.
            if (memoCache && memoCache.url === url) return memoCache.index;
            const disk = readDiskCache(url);
            if (disk) {
                process.stderr.write(
                    `antoskill: remote index unavailable (${(err as Error).message}); ` +
                        `using cached copy of ${url} from ${disk.savedAt || "an earlier run"}.\n`,
                );
                return disk.index;
            }
            process.stderr.write(`antoskill: remote index unavailable (${(err as Error).message}); using bundled seed.\n`);
            return validateIndex(JSON.parse(fs.readFileSync(seedIndexPath(), "utf8")));
        }
    }

    if (url) {
        // Local file path (absolute or relative; MSYS-style "/d/..." is normalized on Windows).
        return validateIndex(JSON.parse(fs.readFileSync(path.resolve(normalizeInputPath(url)), "utf8")));
    }

    return validateIndex(JSON.parse(fs.readFileSync(seedIndexPath(), "utf8")));
}

/** Clear the in-memory index cache (used by tests). */
export function clearIndexCache(): void {
    memoCache = null;
}

function validateIndex(data: unknown): SkillIndex {
    const idx = data as SkillIndex;
    if (!idx || typeof idx !== "object" || !Array.isArray(idx.skills)) {
        throw new Error("Invalid skills index: missing `skills` array.");
    }
    const seen = new Set<string>();
    for (const e of idx.skills) {
        if (!e.id || !e.source?.repo || !e.source?.path) {
            throw new Error(`Invalid index entry: ${JSON.stringify(e).slice(0, 120)}`);
        }
        if (seen.has(e.id)) throw new Error(`Duplicate index id: ${e.id}`);
        seen.add(e.id);
    }
    return idx;
}

/** Look up a single entry by id (the allow-list check used before install). */
export function findEntry(index: SkillIndex, id: string): IndexEntry | undefined {
    return index.skills.find((e) => e.id === id);
}

// --- scoring -------------------------------------------------------------------------------

function tagMatchScore(entryTags: string[], fpTags: Set<string>): { score: number; matched: string[] } {
    if (entryTags.length === 0) return { score: 0, matched: [] };
    const matched = entryTags.filter((t) => fpTags.has(t));
    return { score: matched.length / entryTags.length, matched };
}

function starScore(stars?: number): number {
    if (!stars || stars <= 0) return 0;
    // log10 scaling: 10⭐→0.25, 100→0.5, 1k→0.75, 10k→1.0 (clamped).
    return Math.min(1, Math.log10(stars) / 4);
}

function recencyScore(lastCommit?: string, now: number = Date.now()): number {
    if (!lastCommit) return 0;
    const t = Date.parse(lastCommit);
    if (Number.isNaN(t)) return 0;
    const days = (now - t) / 86_400_000;
    if (days <= 30) return 1;
    if (days >= 365) return 0;
    // Linear decay between 30 and 365 days.
    return 1 - (days - 30) / (365 - 30);
}

function signalScore(sig: QualitySignals | undefined, now: number): { stars: number; recency: number; tests: number; verified: number } {
    return {
        stars: starScore(sig?.stars),
        recency: recencyScore(sig?.lastCommit, now),
        tests: sig?.hasTests ? 1 : 0,
        verified: sig?.verified ? 1 : 0,
    };
}

/**
 * Score one entry against a fingerprint. Returns 0–100 plus the matched tags.
 * `now` is injectable for deterministic tests.
 */
export function scoreEntry(
    entry: IndexEntry,
    fpTags: Set<string>,
    now: number = Date.now(),
): { score: number; whyMatched: string[] } {
    const tm = tagMatchScore(entry.tags, fpTags);
    const s = signalScore(entry.signals, now);
    const raw =
        WEIGHTS.tagMatch * tm.score +
        WEIGHTS.stars * s.stars +
        WEIGHTS.recency * s.recency +
        WEIGHTS.hasTests * s.tests +
        WEIGHTS.verified * s.verified;
    const denom = WEIGHTS.tagMatch + WEIGHTS.stars + WEIGHTS.recency + WEIGHTS.hasTests + WEIGHTS.verified;
    const score = Math.round((raw / denom) * 100);
    return { score, whyMatched: tm.matched };
}

export interface RecommendOptions {
    limit?: number;
    /** ids already installed (to flag / optionally exclude). */
    installedIds?: Set<string>;
    includeInstalled?: boolean;
    /** Injectable clock for tests. */
    now?: number;
    /**
     * Max entries from a single source repo allowed in the result before others get priority.
     * Stops one big multi-skill repo (e.g. 18 Google Cloud skills) from flooding the top-N.
     * Default 2. Set to 0/undefined to disable. Overflow past the cap is only used to backfill
     * if there aren't enough diverse entries to reach `limit`.
     */
    maxPerRepo?: number;
}

/**
 * Rank the index against a project fingerprint.
 * Entries with zero tag overlap are dropped unless the fingerprint itself is empty
 * (in which case we fall back to ranking by quality signals alone).
 */
export function recommend(
    index: SkillIndex,
    fp: ProjectFingerprint,
    opts: RecommendOptions = {},
): Recommendation[] {
    const fpTags = new Set(fp.tags);
    const now = opts.now ?? Date.now();
    const installed = opts.installedIds ?? new Set<string>();
    const emptyFingerprint = fpTags.size === 0;

    const scored = index.skills
        .map((e) => {
            const { score, whyMatched } = scoreEntry(e, fpTags, now);
            return { e, score, whyMatched };
        })
        .filter(({ whyMatched }) => emptyFingerprint || whyMatched.length > 0)
        .filter(({ e }) => opts.includeInstalled || !installed.has(e.id))
        .sort((a, b) => b.score - a.score || a.e.id.localeCompare(b.e.id));

    // Per-repo diversity: take up to `maxPerRepo` from each repo first (in score order), then
    // backfill with the overflow only if we still haven't reached `limit`. This keeps one big
    // multi-skill repo from dominating the top-N while never returning fewer than we could.
    const maxPerRepo = opts.maxPerRepo ?? 2;
    let ordered = scored;
    if (maxPerRepo > 0) {
        const perRepo = new Map<string, number>();
        const primary: typeof scored = [];
        const overflow: typeof scored = [];
        for (const item of scored) {
            const repo = item.e.source.repo;
            const n = perRepo.get(repo) ?? 0;
            if (n < maxPerRepo) {
                perRepo.set(repo, n + 1);
                primary.push(item);
            } else {
                overflow.push(item);
            }
        }
        ordered = [...primary, ...overflow];
    }

    const limited = typeof opts.limit === "number" ? ordered.slice(0, opts.limit) : ordered;

    return limited.map(({ e, score, whyMatched }) => ({
        id: e.id,
        name: e.name,
        description: e.description,
        sourceRepo: e.source.repo,
        refSeen: e.source.ref,
        tags: e.tags,
        score,
        qualitySignals: e.signals ?? {},
        whyMatched,
        alreadyInstalled: installed.has(e.id),
    }));
}
