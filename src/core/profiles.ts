/**
 * Profiles — named groups of skills you can switch between to keep the *installed* set small.
 *
 * The token cost an agent pays is proportional to how many skills are installed in the project
 * (their name+description load into context at startup). Profiles let you *own* many skills as
 * definitions but install only one group at a time: activating a profile installs that group and
 * removes any antoskill-managed skills not in it. It's a fast "switch the installed set", not a
 * runtime sleep (the agent always loads whatever is physically in .claude/skills).
 *
 * Definitions live in a project-level `antoskill.profiles.json` (commit it to share with a team):
 *
 *   {
 *     "active": "frontend",
 *     "profiles": {
 *       "frontend": ["anthropic-frontend-design", "anthropic-web-artifacts-builder", "cypress-author"],
 *       "backend":  ["database-schema-designer", "api-test-suite-builder", "n8n-code-python"]
 *     }
 *   }
 */

import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../util/paths.js";

export interface ProfilesFile {
    /** Name of the currently-active profile, or null if none has been activated. */
    active: string | null;
    /** profile name -> list of skill ids. */
    profiles: Record<string, string[]>;
}

export function profilesPath(projectRoot: string): string {
    return path.join(projectRoot, "antoskill.profiles.json");
}

export function emptyProfiles(): ProfilesFile {
    return { active: null, profiles: {} };
}

export function readProfiles(projectRoot: string): ProfilesFile {
    const p = profilesPath(projectRoot);
    if (!fs.existsSync(p)) return emptyProfiles();
    let data: unknown;
    try {
        data = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch (err) {
        throw new Error(`Corrupt antoskill.profiles.json at ${p}: ${(err as Error).message}`, { cause: err });
    }
    if (typeof data !== "object" || data === null) {
        throw new Error(`Invalid antoskill.profiles.json at ${p}: not an object.`);
    }
    const obj = data as Partial<ProfilesFile>;
    if (!obj.profiles || typeof obj.profiles !== "object") {
        throw new Error(`Invalid antoskill.profiles.json at ${p}: missing 'profiles' object.`);
    }
    return { active: obj.active ?? null, profiles: obj.profiles };
}

export function writeProfiles(projectRoot: string, pf: ProfilesFile): void {
    const ordered: ProfilesFile = {
        active: pf.active ?? null,
        profiles: Object.fromEntries(Object.keys(pf.profiles).sort().map((k) => [k, pf.profiles[k]!])),
    };
    writeFileAtomic(profilesPath(projectRoot), JSON.stringify(ordered, null, 2) + "\n");
}

/** Get a profile's skill ids, or throw if it doesn't exist. */
export function getProfile(pf: ProfilesFile, name: string): string[] {
    const ids = pf.profiles[name];
    if (!ids) {
        const known = Object.keys(pf.profiles);
        throw new Error(`Profile "${name}" not found. Known profiles: ${known.length ? known.join(", ") : "(none defined yet)"}.`);
    }
    return ids;
}
