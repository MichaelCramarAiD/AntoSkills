/**
 * skills.lock read/write. This is the one file committed to git: it pins every installed skill
 * to an immutable SHA + content hash, so `sync` reproduces the exact same skills for teammates.
 */

import fs from "node:fs";
import type { Lockfile, LockEntry } from "./types.js";
import { LOCKFILE_VERSION } from "./types.js";
import { lockfilePath, writeFileAtomic } from "../util/paths.js";

export function emptyLock(): Lockfile {
    return { lockfileVersion: LOCKFILE_VERSION, skills: {} };
}

export function readLock(projectRoot: string): Lockfile {
    const p = lockfilePath(projectRoot);
    if (!fs.existsSync(p)) return emptyLock();
    let data: Lockfile;
    try {
        data = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch (err) {
        throw new Error(`Corrupt skills.lock at ${p}: ${(err as Error).message}`, { cause: err });
    }
    if (typeof data !== "object" || !data.skills) {
        throw new Error(`Invalid skills.lock at ${p}: missing 'skills'.`);
    }
    if (data.lockfileVersion !== LOCKFILE_VERSION) {
        const older = typeof data.lockfileVersion === "number" && data.lockfileVersion < LOCKFILE_VERSION;
        throw new Error(
            `skills.lock version ${data.lockfileVersion} at ${p} is not supported (expected ${LOCKFILE_VERSION}). ` +
                (older
                    ? `It was written by an older antoskill whose content hashes were computed differently; ` +
                      `delete skills.lock and reinstall the listed skills to migrate.`
                    : `It was written by a newer antoskill; upgrade this server.`),
        );
    }
    return data;
}

export function writeLock(projectRoot: string, lock: Lockfile): void {
    const p = lockfilePath(projectRoot);
    // Stable key order for clean diffs; atomic write so a crash never truncates the lockfile.
    const ordered: Lockfile = {
        lockfileVersion: lock.lockfileVersion,
        skills: Object.fromEntries(Object.keys(lock.skills).sort().map((k) => [k, lock.skills[k]!])),
    };
    writeFileAtomic(p, JSON.stringify(ordered, null, 2) + "\n");
}

export function setLockEntry(lock: Lockfile, id: string, entry: LockEntry): Lockfile {
    return { ...lock, skills: { ...lock.skills, [id]: entry } };
}

export function removeLockEntry(lock: Lockfile, id: string): Lockfile {
    const skills = { ...lock.skills };
    delete skills[id];
    return { ...lock, skills };
}
