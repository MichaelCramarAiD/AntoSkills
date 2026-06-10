/**
 * Wire core operations to MCP tools. Thin adapter: validate (zod, via the SDK) → call core →
 * return both a readable text summary and structuredContent.
 *
 * Read-only tools are annotated readOnlyHint:true so clients can auto-approve them. Write tools
 * are annotated readOnlyHint:false (and the install path additionally refuses high-risk skills
 * unless acknowledgeRisk is set) — the client's approval prompt on these is the confirmation gate.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
    recommendForProject,
    previewSkill,
    listInstalled,
    doctor,
    install,
    remove,
    sync,
    update,
    listProfiles,
    defineProfile,
    activateProfile,
} from "../core/install.js";
import { detectProject } from "../core/detect.js";
import {
    detectProjectShape,
    recommendSkillsShape,
    previewSkillShape,
    listInstalledShape,
    doctorShape,
    installSkillsShape,
    removeSkillShape,
    syncShape,
    updateSkillShape,
    listProfilesShape,
    defineProfileShape,
    activateProfileShape,
} from "./schemas.js";

type ToolResult = {
    content: Array<{ type: "text"; text: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
};

function ok(text: string, structured?: Record<string, unknown>): ToolResult {
    return { content: [{ type: "text", text }], structuredContent: structured };
}

function fail(text: string): ToolResult {
    return { content: [{ type: "text", text }], isError: true };
}

/** Wrap a handler so thrown errors become tool errors instead of crashing the server. */
function guard<A>(fn: (args: A) => Promise<ToolResult> | ToolResult) {
    return async (args: A): Promise<ToolResult> => {
        try {
            return await fn(args);
        } catch (err) {
            return fail(`antoskill error: ${(err as Error).message}`);
        }
    };
}

export function registerTools(server: McpServer): void {
    // ---- read-only ----

    server.registerTool(
        "detect_project",
        {
            title: "Detect project stack",
            description: "Fingerprint the project's languages, frameworks, and tools used to match skills.",
            inputSchema: detectProjectShape,
            annotations: { readOnlyHint: true, openWorldHint: false },
        },
        guard(async ({ projectRoot }) => {
            const fp = detectProject(projectRoot);
            return ok(
                `Detected at ${fp.root}\nLanguages: ${fp.languages.join(", ") || "—"}\nFrameworks: ${fp.frameworks.join(", ") || "—"}\nTags: ${fp.tags.join(", ") || "—"}`,
                fp as unknown as Record<string, unknown>,
            );
        }),
    );

    server.registerTool(
        "recommend_skills",
        {
            title: "Recommend skills",
            description: "Rank high-quality skills from the index that match this project, with quality signals and why each matched.",
            inputSchema: recommendSkillsShape,
            annotations: { readOnlyHint: true, openWorldHint: true },
        },
        guard(async ({ projectRoot, limit, includeInstalled }) => {
            const { fingerprint, candidates } = await recommendForProject({ projectRoot, limit, includeInstalled });
            const lines = candidates.length
                ? candidates.map((c) => `• ${c.id} (score ${c.score})${c.alreadyInstalled ? " [installed]" : ""} — ${c.description}\n    matched: ${c.whyMatched.join(", ") || "quality only"}; repo: ${c.sourceRepo}`).join("\n")
                : "No matching skills found in the index.";
            return ok(
                `Project tags: ${fingerprint.tags.join(", ") || "—"}\n\n${lines}\n\nTo install: call install_skills with the chosen ids. Preview first with preview_skill to see its files + safety scan.`,
                { fingerprint, candidates } as unknown as Record<string, unknown>,
            );
        }),
    );

    server.registerTool(
        "preview_skill",
        {
            title: "Preview a skill",
            description: "Resolve a skill to a pinned SHA and show its SKILL.md, file list, scripts, and a static safety scan — review this before installing.",
            inputSchema: previewSkillShape,
            annotations: { readOnlyHint: true, openWorldHint: true },
        },
        guard(async ({ id, ref }) => {
            const p = await previewSkill(id, ref);
            const flags = p.scan.redFlags.length
                ? p.scan.redFlags.map((f) => `  [${f.severity}] ${f.rule} (${f.file}): ${f.message}`).join("\n")
                : "  none";
            return ok(
                `${id} @ ${p.sha.slice(0, 10)} (${p.sourceRepo})\n` +
                    `SKILL.md: ${p.skillMd?.name ?? "?"} — ${p.skillMd?.description ?? ""}\n` +
                    `Files (${p.files.length}): ${p.files.map((f) => f.path).join(", ")}\n` +
                    `Scripts: ${p.scripts.join(", ") || "none"}\n` +
                    `Risk score: ${p.scan.riskScore} — ${p.scan.summary}\nRed flags:\n${flags}`,
                p as unknown as Record<string, unknown>,
            );
        }),
    );

    server.registerTool(
        "list_installed",
        {
            title: "List installed skills",
            description: "List skills recorded in this project's skills.lock.",
            inputSchema: listInstalledShape,
            annotations: { readOnlyHint: true, openWorldHint: false },
        },
        guard(async ({ projectRoot }) => {
            const r = listInstalled(projectRoot);
            const lines = r.installed.length
                ? r.installed.map((s) => `• ${s.id} @ ${s.sha.slice(0, 10)} [${s.targets.join(",")}] (${s.linkType}) — ${s.sourceRepo}`).join("\n")
                : "No skills installed.";
            return ok(`Lockfile: ${r.lockfilePath}\n${lines}`, r as unknown as Record<string, unknown>);
        }),
    );

    server.registerTool(
        "doctor",
        {
            title: "Diagnose antoskill state",
            description: "Check targets, the content store, and links for drift from skills.lock.",
            inputSchema: doctorShape,
            annotations: { readOnlyHint: true, openWorldHint: false },
        },
        guard(async ({ projectRoot }) => {
            const r = doctor(projectRoot);
            const issues = r.issues.length ? r.issues.map((i) => `  - ${i}`).join("\n") : "  none";
            return ok(
                `Root: ${r.root}\nStore: ${r.storePath}\nTargets: ${r.targetsDetected.join(", ")}\nLocked skills: ${r.lockCount}\nIssues:\n${issues}`,
                r as unknown as Record<string, unknown>,
            );
        }),
    );

    // ---- write (the confirmation gate) ----

    server.registerTool(
        "install_skills",
        {
            title: "Install skills",
            description:
                "Install selected skills into Claude Code and/or Codex, pinned to an immutable SHA + hash in skills.lock. Refuses skills the scanner flags as high-risk unless acknowledgeRisk:true. Only ids present in the index can be installed.",
            inputSchema: installSkillsShape,
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
        },
        guard(async ({ projectRoot, skills, targets, linkMode, acknowledgeRisk, allowOverflow }) => {
            const { root, results } = await install({ projectRoot, skills, targets, linkMode, acknowledgeRisk, allowOverflow });
            const lines = results.map((r) => {
                if (r.status === "installed") return `✓ ${r.id} @ ${r.sha?.slice(0, 10)} → [${r.targets?.join(",")}] (${r.linkType})`;
                if (r.status === "refused") return `⚠ ${r.id} REFUSED — ${r.reason}`;
                return `✗ ${r.id} ERROR — ${r.reason}`;
            });
            const refused = results.filter((r) => r.status === "refused");
            const hint = refused.length
                ? `\n\n${refused.length} skill(s) refused for risk. Review the red flags (preview_skill) and, if you trust them, re-run install_skills with acknowledgeRisk:true.`
                : "";
            return ok(`Installed into ${root}:\n${lines.join("\n")}${hint}`, { root, results } as unknown as Record<string, unknown>);
        }),
    );

    server.registerTool(
        "remove_skill",
        {
            title: "Remove a skill",
            description: "Remove an installed skill's links and lockfile entry (and GC its store copy if unused).",
            inputSchema: removeSkillShape,
            annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        },
        guard(async ({ projectRoot, id }) => {
            const { root, outcome } = await remove(projectRoot, id);
            return ok(outcome.status === "removed" ? `Removed ${id} from ${root}.` : `${id} was not installed.`, { root, outcome } as unknown as Record<string, unknown>);
        }),
    );

    server.registerTool(
        "sync",
        {
            title: "Sync skills from lockfile",
            description: "Rebuild the store and links from skills.lock at the pinned SHAs (reproducible; works offline when the store is warm).",
            inputSchema: syncShape,
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
        },
        guard(async ({ projectRoot, linkMode, verify }) => {
            const { root, results } = await sync({ projectRoot, linkMode, verify });
            const lines = results.length ? results.map((r) => `${r.status === "error" ? "✗" : "✓"} ${r.id} — ${r.status}${r.reason ? `: ${r.reason}` : ""}`).join("\n") : "Nothing in skills.lock.";
            return ok(`Synced ${root}:\n${lines}`, { root, results } as unknown as Record<string, unknown>);
        }),
    );

    server.registerTool(
        "update_skill",
        {
            title: "Update a skill",
            description: "Move an installed skill to a newer SHA after a fresh safety scan (re-pins skills.lock). Refuses on new high risk unless acknowledgeRisk:true.",
            inputSchema: updateSkillShape,
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        },
        guard(async ({ projectRoot, id, toRef, linkMode, acknowledgeRisk }) => {
            const { root, outcome } = await update({ projectRoot, id, toRef, linkMode, acknowledgeRisk });
            if (outcome.status === "installed") return ok(`Updated ${id} to ${outcome.sha?.slice(0, 10)} in ${root}.`, { root, outcome } as unknown as Record<string, unknown>);
            if (outcome.status === "refused") return ok(`Update of ${id} refused: ${outcome.reason}`, { root, outcome } as unknown as Record<string, unknown>);
            return fail(`Update of ${id} failed: ${outcome.reason}`);
        }),
    );

    // ---- profiles (named groups you switch between to keep the installed set small) ----

    server.registerTool(
        "list_profiles",
        {
            title: "List skill profiles",
            description: "List defined skill profiles (named groups) and which one is active.",
            inputSchema: listProfilesShape,
            annotations: { readOnlyHint: true, openWorldHint: false },
        },
        guard(async ({ projectRoot }) => {
            const r = listProfiles(projectRoot);
            const lines = r.profiles.length
                ? r.profiles.map((p) => `• ${p.name}${p.active ? " [active]" : ""} (${p.skillIds.length}): ${p.skillIds.join(", ")}`).join("\n")
                : "No profiles defined. Use define_profile to create one.";
            return ok(`Profiles file: ${r.profilesPath}\nActive: ${r.active ?? "(none)"}\n${lines}`, r as unknown as Record<string, unknown>);
        }),
    );

    server.registerTool(
        "define_profile",
        {
            title: "Define a skill profile",
            description: "Create or replace a named profile (a group of skill ids) in antoskill.profiles.json.",
            inputSchema: defineProfileShape,
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        },
        guard(async ({ projectRoot, name, skillIds }) => {
            const r = await defineProfile({ projectRoot, name, skillIds });
            const warn = r.unknownIds.length ? `\n⚠ Not in the index (won't install): ${r.unknownIds.join(", ")}` : "";
            return ok(`Defined profile "${r.name}" with ${r.skillIds.length} skill(s) in ${r.root}.${warn}`, r as unknown as Record<string, unknown>);
        }),
    );

    server.registerTool(
        "activate_profile",
        {
            title: "Activate a skill profile",
            description:
                "Switch the installed set to a profile: install its skills and remove managed skills not in it. This is the token-saving move — the project ends up with only this profile's skills, so the agent loads only those.",
            inputSchema: activateProfileShape,
            annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
        },
        guard(async ({ projectRoot, name, targets, linkMode, acknowledgeRisk }) => {
            const r = await activateProfile({ projectRoot, name, targets, linkMode, acknowledgeRisk });
            const ins = r.installed.map((x) => `${x.status === "installed" ? "✓" : x.status === "refused" ? "⚠" : "✗"} ${x.id}${x.reason ? ` — ${x.reason}` : ""}`);
            const rem = r.removed.length ? `\nRemoved (not in profile): ${r.removed.join(", ")}` : "";
            const note = r.note ? `\n\n${r.note}` : "";
            return ok(`Activated profile "${r.profile}" in ${r.root}:\n${ins.join("\n") || "(nothing to install)"}${rem}${note}`, r as unknown as Record<string, unknown>);
        }),
    );
}
