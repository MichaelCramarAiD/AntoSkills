/**
 * Target-tool detection + the per-tool skills directories.
 *
 * "Targets" are which agent tools a project wants skills installed into. By default antoskill
 * installs into whichever tools the project already uses (presence of .claude / .agents or
 * Codex config), falling back to both. It also keeps the materialized links out of git by
 * writing a scoped .gitignore inside each skills dir.
 */

import fs from "node:fs";
import path from "node:path";
import type { TargetTool } from "./types.js";
import { skillsDirFor } from "../util/paths.js";

const ALL_TARGETS: TargetTool[] = ["claude", "codex"];

/** Detect which target tools this project appears to use. */
export function detectTargets(projectRoot: string): TargetTool[] {
    const found: TargetTool[] = [];
    if (fs.existsSync(path.join(projectRoot, ".claude"))) found.push("claude");
    if (
        fs.existsSync(path.join(projectRoot, ".agents")) ||
        fs.existsSync(path.join(projectRoot, ".codex")) ||
        fs.existsSync(path.join(projectRoot, "AGENTS.md"))
    ) {
        found.push("codex");
    }
    // If we can't tell, target both so the skill is usable from either tool.
    return found.length > 0 ? found : [...ALL_TARGETS];
}

/**
 * Resolve the effective targets for an operation:
 * `requested === "auto"` (or undefined) → detect; otherwise validate the explicit list.
 */
export function resolveTargets(projectRoot: string, requested?: TargetTool[] | "auto"): TargetTool[] {
    if (!requested || requested === "auto") return detectTargets(projectRoot);
    const valid = requested.filter((t): t is TargetTool => ALL_TARGETS.includes(t));
    return valid.length > 0 ? valid : detectTargets(projectRoot);
}

/**
 * Ensure a skills dir exists and carries a .gitignore that ignores antoskill-managed links
 * while keeping the .gitignore itself tracked. Links are regenerated from skills.lock by `sync`,
 * so they should never be committed.
 */
export function ensureSkillsDirGitignore(projectRoot: string, target: TargetTool): void {
    const dir = skillsDirFor(projectRoot, target);
    fs.mkdirSync(dir, { recursive: true });
    const gi = path.join(dir, ".gitignore");
    const body = [
        "# Managed by antoskill. Skill links/copies are regenerated from skills.lock by `sync`.",
        "# Commit skills.lock (at the project root), not these materialized entries.",
        "*",
        "!.gitignore",
        "",
    ].join("\n");
    // Only write if missing or different, to avoid noisy churn.
    let existing = "";
    try {
        existing = fs.readFileSync(gi, "utf8");
    } catch {
        /* not present */
    }
    if (existing !== body) fs.writeFileSync(gi, body);
}

export function skillsDir(projectRoot: string, target: TargetTool): string {
    return skillsDirFor(projectRoot, target);
}
