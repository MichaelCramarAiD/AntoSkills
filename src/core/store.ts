/**
 * Content-addressed store at ~/.antoskill/store/<dirHash>/.
 *
 * A skill version is hashed from its (path, content) pairs into a stable SHA-256. The hash is
 * the integrity value pinned in skills.lock and the store directory name — so the same skill
 * version is stored once, shared across projects, verifiable, and available offline.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { ResolvedSkill } from "./types.js";
import { ensureDir, storeEntryDir } from "../util/paths.js";

/**
 * Compute the stable content hash of a resolved skill.
 * Files are sorted by path; each contributes "path\0length\0" + bytes, length-prefixed to avoid
 * boundary ambiguities. Returns lowercase hex SHA-256.
 */
export function hashSkill(skill: ResolvedSkill): string {
    const h = crypto.createHash("sha256");
    const files = [...skill.files].sort((a, b) => a.path.localeCompare(b.path));
    for (const f of files) {
        const buf = Buffer.from(f.content, "utf8");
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
            fs.writeFileSync(dest, Buffer.from(f.content, "utf8"));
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

/** Verify a store entry's content still hashes to the expected hash. */
export function verifyStoreEntry(hashHex: string): boolean {
    const dir = storeDirForHash(hashHex);
    if (!storeHas(hashHex)) return false;
    const h = crypto.createHash("sha256");
    const files = listFilesRecursive(dir)
        .map((abs) => ({ rel: path.relative(dir, abs).split(path.sep).join("/"), abs }))
        .sort((a, b) => a.rel.localeCompare(b.rel));
    for (const { rel, abs } of files) {
        const buf = fs.readFileSync(abs);
        h.update(rel, "utf8");
        h.update("\0");
        h.update(String(buf.length), "utf8");
        h.update("\0");
        h.update(buf);
        h.update("\0");
    }
    return h.digest("hex") === hashHex;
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

/** Remove a store entry (used by GC when no lock references it). */
export function removeStoreEntry(hashHex: string): void {
    const dir = storeDirForHash(hashHex);
    fs.rmSync(dir, { recursive: true, force: true });
}
