/**
 * Materialize a store directory into a project's skills dir, cross-platform.
 *
 * Strategy:
 *   - Windows: directory **junction** (fs.symlink type 'junction') — needs no admin/Dev Mode,
 *     works for directories, and resolves like a real folder to agents reading SKILL.md.
 *   - macOS/Linux: directory **symlink**.
 *   - Fallback (EPERM / cross-volume / unsupported): recursive **copy**.
 *
 * The chosen LinkType is returned so the lockfile records how each skill was materialized
 * (a 'copy' must be re-copied on update; a link just re-points).
 */

import fs from "node:fs";
import path from "node:path";
import type { LinkType } from "./types.js";
import { ensureDir } from "../util/paths.js";

const isWindows = process.platform === "win32";

/** Windows FILE_ATTRIBUTE_REPARSE_POINT — set on junctions (which lstat reports as directories). */
const FILE_ATTRIBUTE_REPARSE_POINT = 0x400;

/**
 * Whether a path is link-like: a POSIX symlink, or a Windows junction.
 * A junction lstat()s as a directory with isSymbolicLink() === false, so we additionally check
 * the reparse-point attribute (exposed via the bigint stat's `attributes` on Windows).
 */
function isLinkLike(linkPath: string): boolean {
    let st: fs.BigIntStats;
    try {
        st = fs.lstatSync(linkPath, { bigint: true });
    } catch {
        return false;
    }
    if (st.isSymbolicLink()) return true;
    if (isWindows) {
        // `attributes` is present on Windows BigIntStats.
        const attrs = (st as unknown as { attributes?: bigint }).attributes;
        if (attrs !== undefined && (attrs & BigInt(FILE_ATTRIBUTE_REPARSE_POINT)) !== 0n) {
            return true;
        }
    }
    return false;
}

/** Remove whatever currently occupies `linkPath` (symlink, junction, file, or real directory). */
function clearExisting(linkPath: string): void {
    let st: fs.Stats | undefined;
    try {
        st = fs.lstatSync(linkPath);
    } catch {
        return; // nothing there
    }
    // Link-like (POSIX symlink OR Windows junction) and plain files: unlink without recursing,
    // so we never delete the contents of a junction's *target* (the store).
    if (isLinkLike(linkPath) || st.isFile()) {
        // rmSync without `recursive` removes the link/junction node itself. On some Windows
        // setups a junction needs rmdir; rmSync handles both, but guard with a fallback.
        try {
            fs.rmSync(linkPath, { force: true });
        } catch {
            fs.rmdirSync(linkPath);
        }
        return;
    }
    if (st.isDirectory()) {
        // A genuine copied directory: recurse.
        fs.rmSync(linkPath, { recursive: true, force: true });
    }
}

function copyDir(src: string, dest: string): void {
    ensureDir(dest);
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, e.name);
        const d = path.join(dest, e.name);
        if (e.isDirectory()) copyDir(s, d);
        else fs.copyFileSync(s, d);
    }
}

export interface LinkResult {
    linkType: LinkType;
    linkPath: string;
}

/**
 * Link (or copy) `storeDir` to `<skillsDir>/<name>`.
 * `preferred` lets sync honor a previously recorded mode (e.g. force 'copy').
 */
export function linkSkill(
    storeDir: string,
    skillsDir: string,
    name: string,
    preferred?: LinkType,
): LinkResult {
    ensureDir(skillsDir);
    const linkPath = path.join(skillsDir, name);
    clearExisting(linkPath);

    const absTarget = path.resolve(storeDir);

    const tryLink = (): LinkType | undefined => {
        try {
            if (isWindows) {
                fs.symlinkSync(absTarget, linkPath, "junction");
                return "junction";
            }
            fs.symlinkSync(absTarget, linkPath, "dir");
            return "symlink";
        } catch {
            return undefined;
        }
    };

    if (preferred === "copy") {
        copyDir(absTarget, linkPath);
        return { linkType: "copy", linkPath };
    }

    const linked = tryLink();
    if (linked) return { linkType: linked, linkPath };

    // Fallback: copy.
    copyDir(absTarget, linkPath);
    return { linkType: "copy", linkPath };
}

/** Remove a materialized skill from a skills dir, whatever its link type. */
export function unlinkSkill(skillsDir: string, name: string): void {
    clearExisting(path.join(skillsDir, name));
}

/**
 * Resolve where a materialized skill points (for `doctor`).
 * Returns the target for links, or "copy" for a plain directory, or null if missing/broken.
 */
export function resolveLink(skillsDir: string, name: string): { kind: LinkType | "missing"; target?: string } {
    const linkPath = path.join(skillsDir, name);
    let st: fs.Stats;
    try {
        st = fs.lstatSync(linkPath);
    } catch {
        return { kind: "missing" };
    }
    if (isLinkLike(linkPath)) {
        let target: string | undefined;
        try {
            target = fs.readlinkSync(linkPath);
        } catch {
            /* junctions may not always be readlink-able; that's fine */
        }
        // Verify it still resolves to existing content.
        if (!fs.existsSync(linkPath)) return { kind: "missing", target };
        return { kind: isWindows ? "junction" : "symlink", target };
    }
    if (st.isDirectory()) return { kind: "copy" };
    return { kind: "missing" };
}
