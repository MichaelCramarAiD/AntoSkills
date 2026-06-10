/**
 * Cross-platform path helpers: project-root discovery, the antoskill home/store location,
 * and the per-tool skills directories.
 */

import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import type { TargetTool } from "../core/types.js";

/** Manifest filenames that mark a project root, in no particular priority. */
const ROOT_MARKERS = [
    "package.json",
    "pyproject.toml",
    "requirements.txt",
    "go.mod",
    "Cargo.toml",
    "Gemfile",
    "composer.json",
    "pom.xml",
    "build.gradle",
    "build.gradle.kts",
    ".git",
];

/**
 * Normalize a path that may arrive in a non-Windows form before we hand it to path.resolve().
 *
 * On Windows, agents sometimes pass POSIX/MSYS-style paths like "/d/Desktop/proj" or
 * "/c/Users/me". path.resolve() would treat the leading "/" as "root of the current drive" and
 * produce "D:\d\Desktop\proj" — silently inserting the drive letter as an extra directory level
 * (the bug that made antoskill build a parallel, wrong tree). This converts those forms back to
 * real Windows paths BEFORE resolution. No-op on POSIX platforms and for already-Windows paths.
 */
export function normalizeInputPath(input: string): string {
    if (process.platform !== "win32") return input;
    const p = input.trim();
    if (!p) return p;

    // Already a Windows absolute path ("D:\..." or "D:/...") or a UNC path ("\\server\share").
    if (/^[A-Za-z]:[\\/]/.test(p) || /^\\\\/.test(p)) return p;

    // MSYS/Git-Bash/WSL drive form: "/d/Desktop/x" or "\d\Desktop\x" (single leading slash +
    // single drive letter + slash) -> "D:\Desktop\x".
    const msys = /^[\\/]([A-Za-z])[\\/](.*)$/.exec(p);
    if (msys) {
        const drive = msys[1]!.toUpperCase();
        const rest = msys[2]!.replace(/\//g, "\\");
        return `${drive}:\\${rest}`;
    }

    // Bare drive form without trailing slash: "/d" or "\d" -> "D:\".
    const bareDrive = /^[\\/]([A-Za-z])$/.exec(p);
    if (bareDrive) {
        return `${bareDrive[1]!.toUpperCase()}:\\`;
    }

    // Anything else (a relative path, or a stray POSIX absolute path with no drive letter) is
    // left for path.resolve to handle against cwd — which is the correct behavior for relatives.
    return p;
}

/**
 * Find the project root by walking up from `start` until a known marker is found.
 * Falls back to `start` itself if none is found (resolved to an absolute path).
 */
export function findProjectRoot(start: string = process.cwd()): string {
    let dir = path.resolve(normalizeInputPath(start));
    // Walk up to the filesystem root.
     
    while (true) {
        for (const marker of ROOT_MARKERS) {
            if (fs.existsSync(path.join(dir, marker))) {
                return dir;
            }
        }
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    return path.resolve(normalizeInputPath(start));
}

/** antoskill's home directory (store + caches). Override with ANTOSKILL_HOME. */
export function antoskillHome(): string {
    return process.env.ANTOSKILL_HOME
        ? path.resolve(normalizeInputPath(process.env.ANTOSKILL_HOME))
        : path.join(os.homedir(), ".antoskill");
}

/** The content-addressed store root: `<home>/store`. */
export function storeRoot(): string {
    return path.join(antoskillHome(), "store");
}

/** Absolute path of a content-addressed store entry for a given dir hash (hex, no prefix). */
export function storeEntryDir(dirHashHex: string): string {
    return path.join(storeRoot(), dirHashHex);
}

/** The skills directory for a given target tool within a project. */
export function skillsDirFor(projectRoot: string, target: TargetTool): string {
    switch (target) {
        case "claude":
            return path.join(projectRoot, ".claude", "skills");
        case "codex":
            return path.join(projectRoot, ".agents", "skills");
    }
}

/** Path to a project's skills.lock. */
export function lockfilePath(projectRoot: string): string {
    return path.join(projectRoot, "skills.lock");
}

/** Ensure a directory exists (recursive). Returns the path for chaining. */
export function ensureDir(dir: string): string {
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

/**
 * Write a file atomically: write a sibling temp file, then rename it over the destination.
 * A crash mid-write can never leave a truncated skills.lock / profiles / cache file behind.
 *
 * renameSync is atomic-replace on POSIX and on Windows (MoveFileEx with REPLACE_EXISTING).
 * On Windows the rename can transiently fail when the destination is held open (antivirus,
 * another process), so we retry briefly. The fallback NEVER deletes the destination first —
 * a last-resort in-place overwrite leaves the file with either the old or the new bytes, never
 * absent — and the temp file is always cleaned up.
 */
export function writeFileAtomic(p: string, data: string): void {
    const tmp = `${p}.tmp-${process.pid}-${Date.now().toString(36)}`;
    fs.writeFileSync(tmp, data);
    try {
        for (let attempt = 0; ; attempt++) {
            try {
                fs.renameSync(tmp, p);
                return;
            } catch (err) {
                if (attempt >= 5) {
                    // Give up on the atomic path. Overwrite in place from the temp bytes so the
                    // destination always ends up present and correct (loses atomicity, not data).
                    fs.writeFileSync(p, data);
                    return;
                }
                // Brief synchronous backoff for a transient Windows lock on the destination.
                const until = Date.now() + 20 * (attempt + 1);
                while (Date.now() < until) { /* spin briefly */ }
                void err;
            }
        }
    } finally {
        if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true });
    }
}
