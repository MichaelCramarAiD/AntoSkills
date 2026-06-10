/**
 * Install orchestration — the layer the MCP tools call.
 *
 * Read side:  recommendForProject, previewSkill, listInstalled, doctor.
 * Write side: install, remove, sync, update.
 *
 * Safety invariants enforced here (not in the MCP layer, so a future CLI inherits them):
 *   - Only ids present in the index may be installed (source allow-list).
 *   - Every install pins an immutable commit SHA + content hash into skills.lock.
 *   - High-risk skills are refused unless the caller passes acknowledgeRisk: true.
 *   - sync re-materializes from the pinned SHA; it can run offline if the store is warm.
 */

import type {
    IndexEntry,
    LinkType,
    Lockfile,
    LockEntry,
    ProjectFingerprint,
    Recommendation,
    ResolvedSkill,
    ScanReport,
    TargetTool,
} from "./types.js";
import { detectProject } from "./detect.js";
import { findEntry, loadIndex, recommend } from "./registry.js";
import { resolveSkill } from "./resolve.js";
import { scanSkill } from "./scan.js";
import { integrityOf, hashFromIntegrity, storeDirForHash, storeHas, verifyStoreEntry, writeToStore, removeStoreEntry } from "./store.js";
import { linkSkill, unlinkSkill, resolveLink } from "./link.js";
import { readLock, writeLock, setLockEntry, removeLockEntry } from "./lock.js";
import { ensureSkillsDirGitignore, resolveTargets, skillsDir, detectTargets } from "./targets.js";
import { findProjectRoot, storeRoot, lockfilePath } from "../util/paths.js";
import { maxInstalled } from "./types.js";
import { readProfiles, writeProfiles, getProfile, profilesPath } from "./profiles.js";

// ---- read side ----------------------------------------------------------------------------

export async function recommendForProject(opts: {
    projectRoot?: string;
    limit?: number;
    includeInstalled?: boolean;
}): Promise<{ fingerprint: ProjectFingerprint; candidates: Recommendation[] }> {
    const fingerprint = detectProject(opts.projectRoot);
    const index = await loadIndex();
    const lock = readLock(fingerprint.root);
    const installedIds = new Set(Object.keys(lock.skills));
    const candidates = recommend(index, fingerprint, {
        limit: opts.limit ?? 10,
        installedIds,
        includeInstalled: opts.includeInstalled ?? false,
    });
    return { fingerprint, candidates };
}

export interface PreviewResult {
    id: string;
    sha: string;
    sourceRepo: string;
    files: Array<{ path: string; size: number; binary: boolean }>;
    skillMd?: { name?: string; description?: string; frontmatter: Record<string, string> };
    scripts: string[];
    scan: ScanReport;
}

export async function previewSkill(id: string, ref?: string): Promise<PreviewResult> {
    const index = await loadIndex();
    const entry = requireEntry(index.skills, id);
    const resolved = await resolveSkill(entry, ref);
    const scan = scanSkill(resolved);
    return {
        id,
        sha: resolved.source.sha,
        sourceRepo: resolved.source.repo,
        files: resolved.files.map((f) => ({ path: f.path, size: f.size, binary: f.binary })),
        skillMd: resolved.skillMd
            ? { name: resolved.skillMd.name, description: resolved.skillMd.description, frontmatter: resolved.skillMd.frontmatter }
            : undefined,
        scripts: resolved.files.filter((f) => f.path.startsWith("scripts/") || /\.(sh|bash|ps1|py|rb|pl|js|mjs|cjs|ts)$/i.test(f.path)).map((f) => f.path),
        scan,
    };
}

export function listInstalled(projectRoot?: string): { root: string; lockfilePath: string; installed: Array<{ id: string; sha: string; integrity: string; targets: TargetTool[]; linkType: LinkType; sourceRepo: string }> } {
    const root = findProjectRoot(projectRoot);
    const lock = readLock(root);
    const installed = Object.entries(lock.skills).map(([id, e]) => ({
        id,
        sha: e.source.sha,
        integrity: e.integrity,
        targets: e.targets,
        linkType: e.linkType,
        sourceRepo: e.source.repo,
    }));
    return { root, lockfilePath: lockfilePath(root), installed };
}

export interface DoctorReport {
    root: string;
    storePath: string;
    targetsDetected: TargetTool[];
    lockCount: number;
    issues: string[];
}

export function doctor(projectRoot?: string): DoctorReport {
    const root = findProjectRoot(projectRoot);
    const lock = readLock(root);
    const issues: string[] = [];
    for (const [id, e] of Object.entries(lock.skills)) {
        const hex = hashFromIntegrity(e.integrity);
        if (!storeHas(hex)) {
            issues.push(`store missing for "${id}" (run sync to refetch its pinned SHA ${e.source.sha.slice(0, 7)})`);
        } else if (!verifyStoreEntry(hex)) {
            issues.push(`store integrity mismatch for "${id}"`);
        }
        const name = lockedDirName(id, e);
        for (const t of e.targets) {
            const r = resolveLink(skillsDir(root, t), name);
            if (r.kind === "missing") issues.push(`link missing for "${id}" in ${t} (run sync)`);
        }
    }
    return {
        root,
        storePath: storeRoot(),
        targetsDetected: detectTargets(root),
        lockCount: Object.keys(lock.skills).length,
        issues,
    };
}

// ---- write side ---------------------------------------------------------------------------

export interface InstallRequest {
    projectRoot?: string;
    skills: Array<{ id: string; ref?: string }>;
    targets?: TargetTool[] | "auto";
    linkMode?: LinkType | "auto";
    acknowledgeRisk?: boolean;
    /** Bypass the installed-count cap when the user deliberately wants more (token-budget guard). */
    allowOverflow?: boolean;
}

export interface InstallOutcome {
    id: string;
    status: "installed" | "refused" | "error";
    sha?: string;
    integrity?: string;
    targets?: TargetTool[];
    linkType?: LinkType;
    scan?: ScanReport;
    reason?: string;
}

export async function install(req: InstallRequest): Promise<{ root: string; results: InstallOutcome[] }> {
    const root = findProjectRoot(req.projectRoot);
    const index = await loadIndex();
    const targets = resolveTargets(root, req.targets);
    for (const t of targets) ensureSkillsDirGitignore(root, t);

    let lock = readLock(root);
    const results: InstallOutcome[] = [];

    // Token-budget guard: cap how many skills end up installed in this project. New ids that
    // aren't already in the lock count toward the cap; re-installs of existing ids don't.
    const cap = maxInstalled();
    const existingCount = Object.keys(lock.skills).length;
    const newIds = req.skills.map((s) => s.id).filter((id) => !lock.skills[id]);
    const uniqueNew = [...new Set(newIds)];
    if (!req.allowOverflow && existingCount + uniqueNew.length > cap) {
        const allowedNew = Math.max(0, cap - existingCount);
        return {
            root,
            results: req.skills.map((s) => ({
                id: s.id,
                status: "refused" as const,
                reason:
                    `Install cap reached: project has ${existingCount} skill(s), cap is ${cap} ` +
                    `(loading many skills bloats the agent's context/token budget). ` +
                    `${allowedNew > 0 ? `Install at most ${allowedNew} more, ` : `Remove some first, `}` +
                    `raise it via ANTOSKILL_MAX_INSTALL, or re-run with allowOverflow:true.`,
            })),
        };
    }

    for (const { id, ref } of req.skills) {
        try {
            const entry = requireEntry(index.skills, id); // allow-list enforcement
            const resolved = await resolveSkill(entry, ref);
            const scan = scanSkill(resolved);

            if (scan.requiresAcknowledgement && !req.acknowledgeRisk) {
                results.push({
                    id,
                    status: "refused",
                    sha: resolved.source.sha,
                    scan,
                    reason: `Risk score ${scan.riskScore} ≥ threshold. Re-run install with acknowledgeRisk:true to proceed after reviewing the red flags.`,
                });
                continue;
            }

            const dirName = installDirName(id);
            const outcome = materialize(root, resolved, targets, dirName, req.linkMode);
            lock = setLockEntry(lock, id, {
                source: resolved.source,
                integrity: outcome.integrity,
                targets,
                linkType: outcome.linkType,
                installedAt: nowIso(),
                name: dirName,
            });
            results.push({ id, status: "installed", sha: resolved.source.sha, integrity: outcome.integrity, targets, linkType: outcome.linkType, scan });
        } catch (err) {
            results.push({ id, status: "error", reason: (err as Error).message });
        }
    }

    writeLock(root, lock);
    return { root, results };
}

export interface RemoveOutcome {
    id: string;
    status: "removed" | "not-found";
}

export function remove(projectRoot: string | undefined, id: string): { root: string; outcome: RemoveOutcome } {
    const root = findProjectRoot(projectRoot);
    let lock = readLock(root);
    const entry = lock.skills[id];
    if (!entry) return { root, outcome: { id, status: "not-found" } };

    const name = lockedDirName(id, entry);
    for (const t of entry.targets) {
        unlinkSkill(skillsDir(root, t), name);
    }
    lock = removeLockEntry(lock, id);
    writeLock(root, lock);

    // GC the store entry if nothing else references its hash.
    gcStore(lock, hashFromIntegrity(entry.integrity));

    return { root, outcome: { id, status: "removed" } };
}

export interface SyncOutcome {
    id: string;
    status: "ok" | "refetched" | "error";
    reason?: string;
}

/**
 * Rebuild the store + links from skills.lock at the pinned SHAs.
 * Reproducible for teammates/CI; uses the store offline when present, otherwise refetches the
 * pinned SHA. Verifies content hash on every entry.
 */
export async function sync(opts: { projectRoot?: string; linkMode?: LinkType | "auto"; verify?: boolean }): Promise<{ root: string; results: SyncOutcome[] }> {
    const root = findProjectRoot(opts.projectRoot);
    const lock = readLock(root);
    const index = await loadIndex().catch(() => null); // index optional for sync
    const results: SyncOutcome[] = [];

    for (const [id, e] of Object.entries(lock.skills)) {
        try {
            const hex = hashFromIntegrity(e.integrity);
            let refetched = false;

            if (!storeHas(hex)) {
                // Refetch the pinned SHA. Prefer the index entry's repo/path; fall back to lock source.
                const entry: IndexEntry =
                    (index && findEntry(index, id)) ??
                    ({ id, name: id, description: id, source: e.source, tags: [] } as IndexEntry);
                const resolved = await resolveSkill(entry, e.source.sha);
                const got = integrityOf(resolved);
                if (got !== e.integrity) {
                    results.push({ id, status: "error", reason: `integrity mismatch on refetch (lock ${e.integrity}, got ${got})` });
                    continue;
                }
                writeToStore(resolved);
                refetched = true;
            } else if (opts.verify !== false && !verifyStoreEntry(hex)) {
                results.push({ id, status: "error", reason: "store integrity verification failed" });
                continue;
            }

            for (const t of e.targets) {
                ensureSkillsDirGitignore(root, t);
                linkSkill(storeDirForHash(hex), skillsDir(root, t), lockedDirName(id, e), resolveLinkMode(opts.linkMode, e.linkType));
            }
            results.push({ id, status: refetched ? "refetched" : "ok" });
        } catch (err) {
            results.push({ id, status: "error", reason: (err as Error).message });
        }
    }
    return { root, results };
}

export async function update(opts: { projectRoot?: string; id: string; toRef?: string; acknowledgeRisk?: boolean; linkMode?: LinkType | "auto" }): Promise<{ root: string; outcome: InstallOutcome }> {
    const root = findProjectRoot(opts.projectRoot);
    const index = await loadIndex();
    const lock = readLock(root);
    const existing = lock.skills[opts.id];
    if (!existing) {
        return { root, outcome: { id: opts.id, status: "error", reason: `"${opts.id}" is not installed` } };
    }
    const entry = requireEntry(index.skills, opts.id);
    // "latest" (or unset) → the index's current ref; otherwise the explicit ref the caller asked for.
    const targetRef = !opts.toRef || opts.toRef === "latest" ? entry.source.ref : opts.toRef;
    const resolved = await resolveSkill(entry, targetRef);
    const scan = scanSkill(resolved);
    if (scan.requiresAcknowledgement && !opts.acknowledgeRisk) {
        return { root, outcome: { id: opts.id, status: "refused", sha: resolved.source.sha, scan, reason: `New version risk score ${scan.riskScore} ≥ threshold; re-run with acknowledgeRisk:true.` } };
    }
    const dirName = installDirName(opts.id);
    const oldName = lockedDirName(opts.id, existing);
    // If an older lockfile used a path-segment name, remove that stale link before re-materializing.
    if (oldName !== dirName) {
        for (const t of existing.targets) unlinkSkill(skillsDir(root, t), oldName);
    }
    const outcome = materialize(root, resolved, existing.targets, dirName, opts.linkMode);
    const oldHex = hashFromIntegrity(existing.integrity);
    const newLock = setLockEntry(lock, opts.id, {
        source: resolved.source,
        integrity: outcome.integrity,
        targets: existing.targets,
        linkType: outcome.linkType,
        installedAt: nowIso(),
        name: dirName,
    });
    writeLock(root, newLock);
    if (oldHex !== hashFromIntegrity(outcome.integrity)) gcStore(newLock, oldHex);
    return { root, outcome: { id: opts.id, status: "installed", sha: resolved.source.sha, integrity: outcome.integrity, targets: existing.targets, linkType: outcome.linkType, scan } };
}

// ---- profiles -----------------------------------------------------------------------------

export interface ProfileSummary {
    name: string;
    skillIds: string[];
    active: boolean;
}

export function listProfiles(projectRoot?: string): { root: string; profilesPath: string; active: string | null; profiles: ProfileSummary[] } {
    const root = findProjectRoot(projectRoot);
    const pf = readProfiles(root);
    const profiles = Object.entries(pf.profiles).map(([name, skillIds]) => ({
        name,
        skillIds,
        active: pf.active === name,
    }));
    return { root, profilesPath: profilesPath(root), active: pf.active, profiles };
}

/** Create or replace a profile's skill id list. Validates ids exist in the index. */
export async function defineProfile(opts: { projectRoot?: string; name: string; skillIds: string[] }): Promise<{ root: string; name: string; skillIds: string[]; unknownIds: string[] }> {
    const root = findProjectRoot(opts.projectRoot);
    const index = await loadIndex();
    const known = new Set(index.skills.map((s) => s.id));
    const unknownIds = opts.skillIds.filter((id) => !known.has(id));
    const pf = readProfiles(root);
    pf.profiles[opts.name] = opts.skillIds;
    writeProfiles(root, pf);
    return { root, name: opts.name, skillIds: opts.skillIds, unknownIds };
}

export interface ActivateOutcome {
    root: string;
    profile: string;
    installed: InstallOutcome[];
    removed: string[];
    note?: string;
}

/**
 * Activate a profile: install its skills and remove any antoskill-managed skills that are NOT in
 * it (switching the installed set). This is the token-saving operation — the project ends up with
 * only this profile's skills physically present, so the agent only loads those.
 *
 * Atomicity: installs the new set FIRST, and only removes the skills that aren't in the profile
 * once the installs have run. If installing a skill fails, the previously-active skills are left
 * in place rather than removed — so a failed activation never leaves the project empty/half-set.
 */
export async function activateProfile(opts: {
    projectRoot?: string;
    name: string;
    targets?: TargetTool[] | "auto";
    linkMode?: LinkType | "auto";
    acknowledgeRisk?: boolean;
}): Promise<ActivateOutcome> {
    const root = findProjectRoot(opts.projectRoot);
    const pf = readProfiles(root);
    const wanted = getProfile(pf, opts.name);
    const wantedSet = new Set(wanted);

    // 1. Install the profile's skills that aren't already installed (BEFORE removing anything).
    const lockBefore = readLock(root);
    const toInstall = wanted.filter((id) => !lockBefore.skills[id]);
    const { results } = await install({
        projectRoot: root,
        skills: toInstall.map((id) => ({ id })),
        targets: opts.targets,
        linkMode: opts.linkMode,
        acknowledgeRisk: opts.acknowledgeRisk,
        // A profile is a deliberate set; allow it to exceed the soft cap but note it.
        allowOverflow: true,
    });

    // 2. If any wanted skill failed to install, abort the switch: leave the old set untouched so
    //    the project is never left empty/half-configured. The caller sees the failures in results.
    const failed = results.filter((r) => r.status !== "installed");
    if (failed.length > 0) {
        return {
            root,
            profile: opts.name,
            installed: results,
            removed: [],
            note: `Activation aborted: ${failed.length} skill(s) could not be installed (${failed.map((f) => f.id).join(", ")}). The previously-active skills were left in place. Resolve the errors and retry.`,
        };
    }

    // 3. Now that the new set is in place, remove currently-installed skills not in the profile.
    const lockAfterInstall = readLock(root);
    const removed: string[] = [];
    for (const id of Object.keys(lockAfterInstall.skills)) {
        if (!wantedSet.has(id)) {
            remove(root, id);
            removed.push(id);
        }
    }

    // 4. Record the active profile.
    pf.active = opts.name;
    writeProfiles(root, pf);

    const note =
        wanted.length > maxInstalled()
            ? `Profile has ${wanted.length} skills (> the ${maxInstalled()} soft cap). That many installed skills enlarges the agent's startup context; consider a smaller profile.`
            : undefined;

    return { root, profile: opts.name, installed: results, removed, note };
}

// ---- helpers ------------------------------------------------------------------------------

function requireEntry(entries: IndexEntry[], id: string): IndexEntry {
    const e = entries.find((x) => x.id === id);
    if (!e) {
        throw new Error(`"${id}" is not in the skills index. Only indexed skills can be installed.`);
    }
    return e;
}

/**
 * The directory name a skill is materialized as. Uses the skill's unique id (sanitized to a safe
 * filesystem name) so two skills whose source paths end in the same segment never collide.
 */
function installDirName(id: string): string {
    const safe = id
        .replace(/[^A-Za-z0-9._-]/g, "-")
        .replace(/^\.+/, "") // no leading dots (avoid "." / ".." / hidden)
        .replace(/^-+|-+$/g, "");
    return safe || "skill";
}

/**
 * Resolve the on-disk directory name for an already-installed skill: prefer the name recorded in
 * the lockfile (new installs), falling back to the source path's last segment for older lockfiles
 * written before the `name` field existed.
 */
function lockedDirName(id: string, entry: LockEntry): string {
    return entry.name ?? entry.source.path.split("/").pop() ?? installDirName(id);
}

/** Resolve the link mode to pass to linkSkill: explicit mode, or undefined for "auto". */
function resolveLinkMode(linkMode: LinkType | "auto" | undefined, fallback?: LinkType): LinkType | undefined {
    if (linkMode === "auto") return undefined;
    return linkMode ?? fallback;
}

function materialize(root: string, resolved: ResolvedSkill, targets: TargetTool[], name: string, linkMode?: LinkType | "auto"): { integrity: string; linkType: LinkType } {
    const { hashHex } = writeToStore(resolved);
    const integrity = `sha256-${hashHex}`;
    let linkType: LinkType = "copy";
    for (const t of targets) {
        const res = linkSkill(storeDirForHash(hashHex), skillsDir(root, t), name, resolveLinkMode(linkMode));
        linkType = res.linkType;
    }
    return { integrity, linkType };
}

/** Remove a store entry only if no lock entry still references its hash. */
function gcStore(lock: Lockfile, hex: string): void {
    const stillUsed = Object.values(lock.skills).some((e) => hashFromIntegrity(e.integrity) === hex);
    if (!stillUsed) removeStoreEntry(hex);
}

function nowIso(): string {
    return new Date().toISOString();
}
