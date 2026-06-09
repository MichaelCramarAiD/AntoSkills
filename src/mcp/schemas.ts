/**
 * Zod input shapes for the MCP tools.
 *
 * The SDK's registerTool takes a ZodRawShape (a plain object of zod validators), not a wrapped
 * z.object(...). Each export here is that raw shape.
 */

import { z } from "zod";

const projectRoot = z
    .string()
    .optional()
    .describe("Absolute path to the project root. Defaults to the server's working directory.");

const targets = z
    .array(z.enum(["claude", "codex"]))
    .optional()
    .describe("Which tools to install into. Omit to auto-detect (.claude / .agents). ");

const linkMode = z
    .enum(["auto", "junction", "symlink", "copy"])
    .optional()
    .describe("How to materialize skills. 'auto' picks junction/symlink with copy fallback.");

export const detectProjectShape = {
    projectRoot,
};

export const recommendSkillsShape = {
    projectRoot,
    limit: z.number().int().positive().max(50).optional().describe("Max recommendations (default 10)."),
    includeInstalled: z.boolean().optional().describe("Include already-installed skills (default false)."),
};

export const previewSkillShape = {
    id: z.string().describe("The skill id from the index to preview."),
    ref: z.string().optional().describe("Optional branch/tag/sha to preview instead of the index default."),
};

export const listInstalledShape = {
    projectRoot,
};

export const doctorShape = {
    projectRoot,
};

export const installSkillsShape = {
    projectRoot,
    skills: z
        .array(
            z.object({
                id: z.string().describe("Skill id from the index (allow-listed)."),
                ref: z.string().optional().describe("Optional branch/tag/sha; resolved to a pinned SHA."),
            }),
        )
        .min(1)
        .describe("Skills to install. Only ids present in the index are accepted."),
    targets,
    linkMode,
    acknowledgeRisk: z
        .boolean()
        .optional()
        .describe("Set true to proceed installing skills the scanner flagged as high-risk."),
    allowOverflow: z
        .boolean()
        .optional()
        .describe("Set true to exceed the installed-skill cap (the cap keeps the agent's context/token use low)."),
};

export const removeSkillShape = {
    projectRoot,
    id: z.string().describe("Installed skill id to remove."),
};

export const syncShape = {
    projectRoot,
    linkMode,
    verify: z.boolean().optional().describe("Verify store integrity (default true)."),
};

export const updateSkillShape = {
    projectRoot,
    id: z.string().describe("Installed skill id to update."),
    toRef: z.string().optional().describe("Target ref ('latest' by default, or a branch/tag/sha)."),
    linkMode,
    acknowledgeRisk: z.boolean().optional().describe("Acknowledge risk for the new version if flagged."),
};

export const listProfilesShape = {
    projectRoot,
};

export const defineProfileShape = {
    projectRoot,
    name: z.string().describe("Profile name, e.g. 'frontend' or 'backend'."),
    skillIds: z.array(z.string()).min(1).describe("Skill ids that belong to this profile (must be in the index)."),
};

export const activateProfileShape = {
    projectRoot,
    name: z.string().describe("Profile to activate. Installs its skills and removes managed skills not in it."),
    targets,
    linkMode,
    acknowledgeRisk: z.boolean().optional().describe("Acknowledge risk for any high-risk skills in the profile."),
};
