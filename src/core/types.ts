/**
 * Shared types for antoskill's core library.
 *
 * The `core/` modules are pure (no MCP dependency) so they can back a future CLI as well as
 * the MCP server. These types are the vocabulary every module speaks.
 */

/** Which agent tool a skill is linked into. */
export type TargetTool = "claude" | "codex";

/** How a skill directory is materialized into a project. */
export type LinkType = "junction" | "symlink" | "copy";

/** Where a skill's content comes from. Only `github` is supported in the MVP. */
export interface SkillSource {
    type: "github";
    /** "owner/name". */
    repo: string;
    /** Path to the skill directory within the repo (the dir containing SKILL.md). */
    path: string;
    /** The human-facing ref requested (branch/tag/sha). Recorded for provenance. */
    ref: string;
    /** The immutable commit SHA the ref resolved to. This is what install pins. */
    sha?: string;
}

/** A single entry in the skills index (a *pointer*, never content). */
export interface IndexEntry {
    /** Stable unique id, e.g. "react-testing". The model may only install by id. */
    id: string;
    /** Display name (usually mirrors the SKILL.md `name`). */
    name: string;
    /** One-line summary shown in recommendations. */
    description: string;
    source: SkillSource;
    /** Fingerprint tags this skill is relevant to, e.g. ["react", "vitest"]. */
    tags: string[];
    /** Quality signals, refreshed out-of-band by the index crawler. */
    signals?: QualitySignals;
}

/** Quality signals used for scoring. All optional; absent signals score neutral/low. */
export interface QualitySignals {
    stars?: number;
    /** ISO timestamp of the last commit to the source repo. */
    lastCommit?: string;
    /** Whether the skill or its repo ships tests. */
    hasTests?: boolean;
    /** Whether the publisher is on the verified allow-list. */
    verified?: boolean;
}

/** The whole index document. */
export interface SkillIndex {
    indexVersion: number;
    skills: IndexEntry[];
}

/** Result of fingerprinting a project. */
export interface ProjectFingerprint {
    /** Absolute project root (nearest dir with a recognized manifest, else cwd). */
    root: string;
    languages: string[];
    frameworks: string[];
    packageManagers: string[];
    /** Flat, de-duplicated tag set used for matching against IndexEntry.tags. */
    tags: string[];
    /** Human-readable notes about what was detected, for transparency. */
    signals: string[];
}

/** A scored recommendation returned to the agent. */
export interface Recommendation {
    id: string;
    name: string;
    description: string;
    sourceRepo: string;
    /** The ref the index points at (what "latest" currently means). */
    refSeen: string;
    tags: string[];
    /** 0–100. */
    score: number;
    qualitySignals: QualitySignals;
    /** Which fingerprint tags caused the match. */
    whyMatched: string[];
    alreadyInstalled: boolean;
}

/** A file fetched from a skill directory. */
export interface SkillFile {
    /** Path relative to the skill directory root, POSIX-style. */
    path: string;
    /** UTF-8 text content. Empty for binary blobs (see contentBase64). */
    content: string;
    /**
     * Base64 of the raw bytes, present only when `binary` is true. Binary files (fonts, images)
     * must round-trip through the store and the integrity hash byte-for-byte; only the text
     * scanner ignores them.
     */
    contentBase64?: string;
    /** Size in bytes. */
    size: number;
    /** True if the blob looked binary (content is empty / not used for scanning). */
    binary: boolean;
}

/** A skill resolved at a concrete SHA, with its files materialized in memory. */
export interface ResolvedSkill {
    id: string;
    source: Required<SkillSource>;
    files: SkillFile[];
    /** Parsed SKILL.md (frontmatter + body), if present. */
    skillMd?: ParsedSkillMd;
}

/** Parsed SKILL.md. */
export interface ParsedSkillMd {
    name?: string;
    description?: string;
    /** Raw frontmatter as key→string, for surfacing e.g. allowed-tools. */
    frontmatter: Record<string, string>;
    body: string;
}

export type RiskSeverity = "low" | "medium" | "high";

/** One finding from the static scanner. */
export interface RedFlag {
    rule: string;
    severity: RiskSeverity;
    /** File the finding is in (relative path), or "*" for skill-wide. */
    file: string;
    /** Short human explanation + evidence snippet. */
    message: string;
}

/** Output of scanning a resolved skill. */
export interface ScanReport {
    /** 0–100; higher = riskier. */
    riskScore: number;
    redFlags: RedFlag[];
    /** One-line human summary. */
    summary: string;
    /** Convenience: riskScore >= the refuse threshold. */
    requiresAcknowledgement: boolean;
}

/** One skill's record inside skills.lock. */
export interface LockEntry {
    source: Required<SkillSource>;
    /** "sha256-<hex>" hash of the skill's directory content. */
    integrity: string;
    targets: TargetTool[];
    linkType: LinkType;
    installedAt: string;
    /**
     * The directory name this skill was materialized as under `.claude/skills` / `.agents/skills`.
     * Always the (unique) skill id for installs made by this version, so two skills whose source
     * paths share a last segment can't collide. Optional for backward compatibility with older
     * lockfiles, where it's derived from the source path's last segment.
     */
    name?: string;
}

/** The skills.lock document (committed to git). */
export interface Lockfile {
    lockfileVersion: number;
    skills: Record<string, LockEntry>;
}

/**
 * Version 2: content hashes switched from locale-dependent localeCompare ordering to bytewise
 * path ordering, and binary file bytes are now included in the hash — both change integrity
 * values, so v1 lockfiles must be regenerated (delete skills.lock and reinstall).
 */
export const LOCKFILE_VERSION = 2;
export const INDEX_VERSION = 1;

/** Risk score at/above which install refuses without explicit acknowledgement. */
export const RISK_REFUSE_THRESHOLD = 40;

/**
 * Default cap on how many skills may be installed into a single project.
 *
 * This is a token-budget guard, not an arbitrary limit: at session start, Claude Code / Codex
 * load the name+description of EVERY installed skill into the agent's context, and that list is
 * budget-capped (Codex ~2% of context / 8000 chars) — past it, descriptions get truncated and
 * some skills are dropped. Keeping the installed set small keeps that load cheap and lossless.
 * antoskill's value is a large *candidate* index but a small *installed* set. Override with the
 * ANTOSKILL_MAX_INSTALL env var.
 */
export const DEFAULT_MAX_INSTALLED = 8;

/** Resolve the effective install cap from env, falling back to the default. */
export function maxInstalled(): number {
    const raw = process.env.ANTOSKILL_MAX_INSTALL;
    if (raw) {
        const n = Number.parseInt(raw, 10);
        if (Number.isFinite(n) && n > 0) return n;
    }
    return DEFAULT_MAX_INSTALLED;
}
