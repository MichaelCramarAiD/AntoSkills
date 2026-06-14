/**
 * Cross-process mutex for per-project read-modify-write sequences.
 *
 * Claude Code and Codex can each spawn an antoskill server against the same project, so two
 * concurrent installs/removes would read-modify-write skills.lock with last-writer-wins —
 * the loser's entries vanish while its links stay on disk. mkdir is atomic on every platform,
 * so a lock *directory* under the antoskill home serves as the mutex. Locks left behind by a
 * crashed holder are stolen once they go stale, and an owner token guards release so a holder
 * whose stale lock was stolen never deletes the new holder's lock.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { antoskillHome, ensureDir } from "./paths.js";

const STALE_MS = 60_000;
const POLL_MS = 50;
const ACQUIRE_TIMEOUT_MS = 30_000;

function sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
}

/** The lock dir for a project, keyed by a hash of its (case-normalized) absolute root. */
function lockDirFor(projectRoot: string): string {
    const abs = path.resolve(projectRoot);
    const key = process.platform === "win32" ? abs.toLowerCase() : abs;
    const hash = crypto.createHash("sha256").update(key).digest("hex").slice(0, 16);
    return path.join(antoskillHome(), "locks", hash);
}

/** Read the owner token a lock dir was stamped with, or null if unreadable. */
function readToken(lockDir: string): string | null {
    try {
        return fs.readFileSync(path.join(lockDir, "owner"), "utf8");
    } catch {
        return null;
    }
}

/**
 * Run `fn` while holding the project's lock. Re-entrant calls are NOT supported — callers that
 * compose locked operations (e.g. activateProfile calling install) must use the unlocked
 * internals inside a single withProjectLock.
 */
export async function withProjectLock<T>(projectRoot: string, fn: () => Promise<T>): Promise<T> {
    const lockDir = lockDirFor(projectRoot);
    ensureDir(path.dirname(lockDir));
    // A unique token identifying THIS acquisition, so release only removes a lock we still own
    // (a holder whose stale lock was stolen must not delete the thief's fresh lock).
    const token = `${process.pid}-${crypto.randomBytes(8).toString("hex")}`;
    const deadline = Date.now() + ACQUIRE_TIMEOUT_MS;

    for (;;) {
        try {
            fs.mkdirSync(lockDir);
            // Stamp ownership immediately after winning the mkdir race.
            fs.writeFileSync(path.join(lockDir, "owner"), token);
            break;
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
            // Steal locks whose holder crashed (mtime stale). statSync + rmdirSync share one try
            // so a race with the holder's release (ENOENT) just falls through to a retry.
            try {
                const st = fs.statSync(lockDir);
                if (Date.now() - st.mtimeMs > STALE_MS) {
                    fs.rmSync(lockDir, { recursive: true, force: true });
                    continue;
                }
            } catch {
                continue; // raced with the holder's release — retry immediately
            }
            if (Date.now() > deadline) {
                throw new Error(
                    `Timed out waiting for another antoskill operation on this project to finish ` +
                        `(lock: ${lockDir}). If no other operation is running, delete that directory.`,
                    { cause: err },
                );
            }
            await sleep(POLL_MS);
        }
    }

    try {
        return await fn();
    } finally {
        // Only remove the lock if we still own it: if our (stale) lock was stolen and rebuilt by
        // another holder, its token differs and we must leave it alone.
        if (readToken(lockDir) === token) {
            try {
                fs.rmSync(lockDir, { recursive: true, force: true });
            } catch {
                /* best-effort */
            }
        }
    }
}
