/**
 * Content-addressed store at ~/.antoskill/store/<dirHash>/.
 *
 * A skill version is hashed from its (path, content) pairs into a stable SHA-256. The hash is
 * the integrity value pinned in skills.lock and the store directory name — so the same skill
 * version is stored once, shared across projects, verifiable, and available offline.
 *
 * Because the store is shared across projects, each entry carries a refs ledger
 * (<dir>.refs.json) of the project roots that installed it; GC may only delete an entry once
 * its last known reference is gone.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { ResolvedSkill, SkillFile } from "./types.js";
import { ensureDir, storeEntryDir, writeFileAtomic } from "../util/paths.js";

/**
 * Bytewise path comparison for hashing order. Deliberately NOT localeCompare: collation
 * differs across OS locales (e.g. Czech sorts "ch" after "h"), which would make the same
 * skill hash differently on teammates' machines and break shared skills.lock files.
 */
function comparePaths(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

/** The exact bytes a skill file materializes as (binary files round-trip via base64). */
function fileBytes(f: SkillFile): Buffer {
    return f.binary && f.contentBase64 !== undefined
        ? Buffer.from(f.contentBase64, "base64")
        : Buffer.from(f.content, "utf8");
}

/**
 * Compute the stable content hash of a resolved skill.
 * Files are sorted by path; each contributes "path\0length\0" + bytes, length-prefixed to avoid
 * boundary ambiguities. Returns lowercase hex SHA-256.
 */
export function hashSkill(skill: ResolvedSkill): string {
    const h = crypto.createHash("sha256");
    const files = [...skill.files].sort((a, b) => comparePaths(a.path, b.path));
    for (const f of files) {
        const buf = fileBytes(f);
        h.update(f.path, "utf8");
        h.update("\0");
        h.update(String(buf.length), "utf8");
        h.update("\0");
        h.update(buf);
        h.update("\0");
    }
    return h.digest("hex");
}

/** Integrity string in Subresource-Integrity-ish form: "sha256-<hex>". */
export function integrityOf(skill: ResolvedSkill): string {
    return `sha256-${hashSkill(skill)}`;
}

/** Parse a "sha256-<hex>" integrity string back to the hex hash. */
export function hashFromIntegrity(integrity: string): string {
    const m = /^sha256-([0-9a-f]+)$/.exec(integrity);
    if (!m) throw new Error(`Bad integrity string: ${integrity}`);
    return m[1]!;
}

/** Absolute path of a skill's directory in the store, by content hash (hex). */
export function storeDirForHash(hashHex: string): string {
    return storeEntryDir(hashHex);
}

/** Whether a store entry already exists (and looks populated). */
export function storeHas(hashHex: string): boolean {
    const dir = storeDirForHash(hashHex);
    return fs.existsSync(dir) && fs.readdirSync(dir).length > 0;
}

/**
 * Write a resolved skill into the store (idempotent). Returns the store dir + hash.
 * If the entry already exists, it is left as-is (content-addressed ⇒ identical by construction).
 */
export function writeToStore(skill: ResolvedSkill): { dir: string; hashHex: string } {
    const hashHex = hashSkill(skill);
    const dir = storeDirForHash(hashHex);
    if (storeHas(hashHex)) return { dir, hashHex };

    // Write to a temp dir then rename, so a crash never leaves a half-written entry.
    const tmp = `${dir}.tmp-${process.pid}-${Date.now().toString(36)}`;
    ensureDir(tmp);
    try {
        for (const f of skill.files) {
            const dest = path.join(tmp, f.path);
            ensureDir(path.dirname(dest));
            fs.writeFileSync(dest, fileBytes(f));
        }
        // Atomic-ish publish.
        if (fs.existsSync(dir)) {
            fs.rmSync(tmp, { recursive: true, force: true });
        } else {
            fs.renameSync(tmp, dir);
        }
    } finally {
        if (fs.existsSync(tmp)) fs.rmSync(tmp, { recursive: true, force: true });
    }
    return { dir, hashHex };
}

/**
 * Hash the on-disk contents of a directory with the same scheme as hashSkill.
 * Used to verify store entries and to detect drift in copy-mode materializations.
 */
export function hashDirContents(dir: string): string {
    const h = crypto.createHash("sha256");
    const files = listFilesRecursive(dir)
        .map((abs) => ({ rel: path.relative(dir, abs).split(path.sep).join("/"), abs }))
        .sort((a, b) => comparePaths(a.rel, b.rel));
    for (const { rel, abs } of files) {
        const buf = fs.readFileSync(abs);
        h.update(rel, "utf8");
        h.update("\0");
        h.update(String(buf.length), "utf8");
        h.update("\0");
        h.update(buf);
        h.update("\0");
    }
    return h.digest("hex");
}

/** Verify a store entry's content still hashes to the expected hash. */
export function verifyStoreEntry(hashHex: string): boolean {
    if (!storeHas(hashHex)) return false;
    return hashDirContents(storeDirForHash(hashHex)) === hashHex;
}

function listFilesRecursive(dir: string): string[] {
    const out: string[] = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...listFilesRecursive(abs));
        else out.push(abs);
    }
    return out;
}

// ---- cross-project reference ledger ---------------------------------------------------------

interface RefsFile {
    /** Normalized absolute project roots that installed this entry. */
    refs: string[];
}

function refsPath(hashHex: string): string {
    return `${storeDirForHash(hashHex)}.refs.json`;
}

/** Project roots compare case-insensitively on Windows. */
function refKey(projectRoot: string): string {
    const abs = path.resolve(projectRoot);
    return process.platform === "win32" ? abs.toLowerCase() : abs;
}

function readRefs(hashHex: string): RefsFile | null {
    try {
        const data = JSON.parse(fs.readFileSync(refsPath(hashHex), "utf8")) as RefsFile;
        return Array.isArray(data.refs) ? data : null;
    } catch {
        return null;
    }
}

/** Record that `projectRoot` references a store entry (idempotent, best-effort). */
export function addStoreRef(hashHex: string, projectRoot: string): void {
    try {
        const key = refKey(projectRoot);
        const cur = readRefs(hashHex) ?? { refs: [] };
        if (cur.refs.includes(key)) return;
        cur.refs.push(key);
        cur.refs.sort();
        writeFileAtomic(refsPath(hashHex), JSON.stringify(cur, null, 2) + "\n");
    } catch {
        /* the ledger is advisory; never fail an install over it */
    }
}

/**
 * Drop `projectRoot`'s reference. Returns the number of OTHER projects still referencing the
 * entry, or null when no ledger exists (entry predates ref tracking — liveness unknown).
 */
export function removeStoreRef(hashHex: string, projectRoot: string): number | null {
    const cur = readRefs(hashHex);
    if (!cur) return null;
    const key = refKey(projectRoot);
    const remaining = cur.refs.filter((r) => r !== key);
    try {
        if (remaining.length === 0) fs.rmSync(refsPath(hashHex), { force: true });
        else writeFileAtomic(refsPath(hashHex), JSON.stringify({ refs: remaining }, null, 2) + "\n");
    } catch {
        /* best-effort */
    }
    return remaining.length;
}

/** Remove a store entry and its refs ledger (callers decide liveness via removeStoreRef). */
export function removeStoreEntry(hashHex: string): void {
    fs.rmSync(storeDirForHash(hashHex), { recursive: true, force: true });
    fs.rmSync(refsPath(hashHex), { force: true });
}
