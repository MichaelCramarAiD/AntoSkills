/**
 * Resolve an index entry to a concrete, immutable ResolvedSkill.
 *
 * Flow: ref -> commit SHA -> tree at SHA -> keep only blobs under the skill's subpath ->
 * fetch each blob -> parse SKILL.md. The returned ResolvedSkill carries the pinned SHA, which
 * is what install records in the lockfile.
 */

import type { IndexEntry, ParsedSkillMd, ResolvedSkill, SkillFile } from "./types.js";
import { fetchBlob, listTree, resolveSha } from "../util/gh.js";

/** Cap to guard against absurdly large skill dirs (defense in depth; skills are small). */
const MAX_FILES = 200;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024; // 10 MiB (some skills bundle larger references/assets)
/** Max concurrent blob fetches — fast but polite to the GitHub API. */
const BLOB_CONCURRENCY = 5;

/** Normalize a repo subpath: strip leading/trailing slashes; "." means the repo root. */
function normalizeDir(p: string): string {
    const s = p.replace(/^\/+/, "").replace(/\/+$/, "");
    return s === "." ? "" : s;
}

/** Windows reserved device names — unrepresentable as files there, so reject everywhere. */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/**
 * Validate a remote-supplied relative file path before it reaches path.join for store writes.
 * Git and GitHub already refuse ".." tree entries, but the index URL is user-swappable and the
 * store materializes onto Windows — defense in depth against traversal and unrepresentable names.
 */
function assertSafeRelPath(rel: string, id: string): void {
    const refuse = (why: string): never => {
        throw new Error(`Skill "${id}" has an unsafe file path "${rel}" (${why}); refusing.`);
    };
    if (!rel) refuse("empty");
    if (rel.includes("\0")) refuse("NUL byte");
    if (rel.includes("\\")) refuse("backslash separator");
    if (rel.startsWith("/") || /^[A-Za-z]:/.test(rel)) refuse("absolute path");
    for (const seg of rel.split("/")) {
        if (!seg || seg === "." || seg === "..") refuse("dot segment");
        if (WINDOWS_RESERVED.test(seg)) refuse("Windows reserved name");
        if (/[. ]$/.test(seg)) refuse("trailing dot/space segment");
    }
}

/** Parse YAML-ish frontmatter from a SKILL.md body. Minimal: flat `key: value` pairs only. */
export function parseSkillMd(content: string): ParsedSkillMd {
    const fm: Record<string, string> = {};
    let body = content;
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(content);
    if (match) {
        body = content.slice(match[0].length);
        for (const line of match[1]!.split(/\r?\n/)) {
            const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
            if (m) {
                let val = m[2]!.trim();
                // Strip surrounding quotes if present.
                if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
                    val = val.slice(1, -1);
                }
                fm[m[1]!] = val;
            }
        }
    }
    return {
        name: fm.name,
        description: fm.description,
        frontmatter: fm,
        body,
    };
}

/**
 * Resolve an index entry to a ResolvedSkill at a concrete SHA.
 * `refOverride` lets callers preview/install a specific branch/tag/sha instead of the index ref.
 */
export async function resolveSkill(entry: IndexEntry, refOverride?: string): Promise<ResolvedSkill> {
    const repo = entry.source.repo;
    const ref = refOverride ?? entry.source.ref;
    const dir = normalizeDir(entry.source.path);

    const sha = await resolveSha(repo, ref);
    const tree = await listTree(repo, sha);

    // dir === "" means the skill lives at the repo root (index path "."): take the whole tree.
    const isRoot = dir === "";
    const prefix = dir + "/";
    const blobs = tree.filter((t) => t.type === "blob" && (isRoot || t.path === dir || t.path.startsWith(prefix)));

    if (blobs.length === 0) {
        throw new Error(`Skill path "${dir || "."}" not found in ${repo}@${sha.slice(0, 7)}.`);
    }
    if (blobs.length > MAX_FILES) {
        throw new Error(`Skill "${entry.id}" has ${blobs.length} files (> ${MAX_FILES}); refusing.`);
    }

    // Size check up-front from the tree's own metadata — fail fast without fetching any blob.
    const totalSize = blobs.reduce((sum, b) => sum + (b.size ?? 0), 0);
    if (totalSize > MAX_TOTAL_BYTES) {
        throw new Error(`Skill "${entry.id}" exceeds ${MAX_TOTAL_BYTES} bytes; refusing.`);
    }

    // Fetch blob contents concurrently (bounded pool) — much faster for multi-file skills.
    const files: SkillFile[] = await mapPool(blobs, BLOB_CONCURRENCY, async (b) => {
        const rel = isRoot ? b.path : b.path.slice(prefix.length) || b.path.split("/").pop()!;
        assertSafeRelPath(rel, entry.id);
        const { bytes, text } = await fetchBlob(repo, b.sha);
        return {
            path: rel,
            content: text ?? "",
            contentBase64: text === null ? bytes.toString("base64") : undefined,
            size: bytes.length,
            binary: text === null,
        };
    });

    // Sort for stable hashing/display (bytewise — locale-independent).
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    const skillMdFile = files.find((f) => f.path === "SKILL.md" || f.path.toLowerCase() === "skill.md");
    const skillMd = skillMdFile ? parseSkillMd(skillMdFile.content) : undefined;

    return {
        id: entry.id,
        // Record "." (not "") for repo-root skills so the lockfile stays unambiguous.
        source: { type: "github", repo, path: dir || ".", ref, sha },
        files,
        skillMd,
    };
}

/**
 * Run `fn` over `items` with at most `concurrency` in flight at once, preserving input order in
 * the result. A small bounded pool: faster than serial, but polite to the GitHub API.
 */
async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
    const results = new Array<R>(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (true) {
            const i = next++;
            if (i >= items.length) break;
            results[i] = await fn(items[i]!, i);
        }
    });
    await Promise.all(workers);
    return results;
}
