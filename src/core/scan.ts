/**
 * Static safety scanner — the compensating control for installing live, un-curated skills.
 *
 * It is heuristic and pattern-based (not an AST/dataflow analysis). Its job is to surface the
 * things a human reviewer should look at before approving an install, and to push the riskiest
 * skills above a threshold so `install_skills` refuses them without explicit acknowledgement.
 * It informs the human gate; it does not replace it.
 */

import type { RedFlag, ResolvedSkill, RiskSeverity, ScanReport, SkillFile } from "./types.js";
import { RISK_REFUSE_THRESHOLD } from "./types.js";

const SEVERITY_WEIGHT: Record<RiskSeverity, number> = { low: 8, medium: 20, high: 35 };

/** Extensions we treat as executable script payloads. */
const SCRIPT_EXT = /\.(sh|bash|zsh|ps1|py|rb|pl|js|mjs|cjs|ts)$/i;

interface Rule {
    rule: string;
    severity: RiskSeverity;
    /** Pattern to search for in text files. */
    pattern: RegExp;
    message: string;
    /** If true, only apply to files that look like scripts. */
    scriptsOnly?: boolean;
}

const RULES: Rule[] = [
    {
        rule: "pipe-to-shell",
        severity: "high",
        pattern: /\b(curl|wget)\b[^\n|]*\|\s*(sudo\s+)?(ba)?sh\b/i,
        message: "Downloads and pipes a remote script directly into a shell (curl|sh).",
    },
    {
        rule: "remote-exec-eval",
        severity: "high",
        pattern: /\b(eval|Invoke-Expression|iex)\b/i,
        message: "Uses eval / Invoke-Expression, which can execute arbitrary constructed code.",
    },
    {
        rule: "shell-out",
        severity: "medium",
        pattern: /\b(child_process|execSync|spawnSync|subprocess|os\.system|Start-Process|popen)\b/,
        message: "Spawns external processes / shells out.",
    },
    {
        rule: "network-egress",
        severity: "medium",
        pattern: /\b(curl|wget|Invoke-WebRequest|Invoke-RestMethod|requests\.(get|post)|urllib|http\.client|fetch\()/i,
        message: "Makes outbound network requests.",
    },
    {
        rule: "secrets-access",
        severity: "medium",
        pattern: /(process\.env|os\.environ|\$env:|~\/\.aws|~\/\.ssh|id_rsa|AWS_SECRET|GITHUB_TOKEN|\.npmrc)/,
        message: "Reads environment variables, credentials, or key material.",
    },
    {
        rule: "install-hook",
        severity: "medium",
        pattern: /\b(postinstall|preinstall)\b|\bpip\s+install\b|\bnpm\s+(i|install)\b|\bgem\s+install\b/i,
        message: "Triggers package installation / lifecycle install hooks.",
    },
    {
        rule: "obfuscation-base64-decode",
        severity: "high",
        pattern: /\b(base64\s+-d|atob\(|b64decode|FromBase64String|[-]EncodedCommand)\b/i,
        message: "Decodes/executes base64-encoded payloads (common obfuscation).",
    },
    {
        rule: "destructive-fs",
        severity: "medium",
        pattern: /\brm\s+-rf\s+[~/]|Remove-Item\s+-Recurse\s+-Force\s+[A-Za-z]:[\\/]/i,
        message: "Performs recursive force-deletes at sensitive paths.",
    },
];

function isScript(file: SkillFile): boolean {
    return SCRIPT_EXT.test(file.path) || file.path.startsWith("scripts/");
}

/**
 * Produce a normalized view of file content that defeats common evasion tricks, so the pattern
 * rules can't be dodged by breaking up keywords. This is heuristic — it widens coverage, it isn't
 * a guarantee. Rules are tested against BOTH the raw and normalized text.
 *
 * Normalizations:
 *  - shell line-continuations: "\" + newline  ->  removed (re-joins split tokens)
 *  - intra-token quotes/backticks: cu"r"l, cu`r`l, cu''rl  ->  curl
 *  - backslash-escaped chars inside words: c\u\r\l, cur\l  ->  curl
 *  - collapse whitespace runs to single spaces
 */
export function normalizeForScan(content: string): string {
    return content
        // join shell line continuations
        .replace(/\\\r?\n/g, "")
        // drop quotes/backticks that sit between word characters (token-splitting evasion)
        .replace(/(\w)["'`]+(?=\w)/g, "$1")
        // drop backslashes that escape a word char (e.g. cur\l -> curl), but keep path separators
        .replace(/\\(\w)/g, "$1")
        // collapse whitespace
        .replace(/[ \t]+/g, " ");
}

/** Test a rule against both raw and normalized content. */
function ruleMatches(rule: Rule, raw: string, normalized: string): boolean {
    return rule.pattern.test(raw) || rule.pattern.test(normalized);
}

/** Detect a long opaque base64/hex blob (obfuscated payload heuristic). */
function hasLongOpaqueBlob(content: string): boolean {
    // A single token of base64/hex >= 200 chars with no whitespace.
    return /[A-Za-z0-9+/=]{200,}/.test(content) || /\b[0-9a-fA-F]{200,}\b/.test(content);
}

/** Pull a short evidence snippet around the first match. */
function evidence(content: string, re: RegExp): string {
    const m = re.exec(content);
    if (!m) return "";
    const idx = m.index;
    const start = Math.max(0, idx - 20);
    const snippet = content.slice(start, idx + m[0].length + 20).replace(/\s+/g, " ").trim();
    return snippet.slice(0, 100);
}

export function scanSkill(skill: ResolvedSkill): ScanReport {
    const flags: RedFlag[] = [];
    const scriptFiles = skill.files.filter(isScript);

    // 1. Presence of executable scripts at all — low-severity awareness flag.
    if (scriptFiles.length > 0) {
        flags.push({
            rule: "contains-scripts",
            severity: "low",
            file: scriptFiles.map((f) => f.path).join(", ").slice(0, 120),
            message: `Skill bundles ${scriptFiles.length} executable script file(s); review before running.`,
        });
    }

    // 2. Pattern rules over text files (raw + normalized to defeat token-splitting evasion).
    for (const file of skill.files) {
        if (file.binary || !file.content) continue;
        const script = isScript(file);
        const normalized = normalizeForScan(file.content);
        for (const rule of RULES) {
            if (rule.scriptsOnly && !script) continue;
            if (ruleMatches(rule, file.content, normalized)) {
                // Prefer evidence from whichever view matched, falling back to normalized.
                const ev = evidence(file.content, rule.pattern) || evidence(normalized, rule.pattern);
                flags.push({
                    rule: rule.rule,
                    severity: rule.severity,
                    file: file.path,
                    message: `${rule.message} (e.g. "${ev}")`,
                });
            }
        }
        if (hasLongOpaqueBlob(file.content)) {
            flags.push({
                rule: "opaque-blob",
                severity: "medium",
                file: file.path,
                message: "Contains a long opaque base64/hex blob (possible hidden payload).",
            });
        }
    }

    // 3. Over-broad permissions declared in SKILL.md frontmatter.
    const allowed = skill.skillMd?.frontmatter["allowed-tools"];
    if (allowed && /(^|[\s,[])\*([\s,\]]|$)/.test(allowed)) {
        flags.push({
            rule: "broad-permissions",
            severity: "medium",
            file: "SKILL.md",
            message: `Declares wildcard tool access (allowed-tools: ${allowed.slice(0, 60)}).`,
        });
    }

    // Score: cap each rule's contribution once (dedupe by rule), sum weights, clamp 0–100.
    const seenRules = new Set<string>();
    let score = 0;
    for (const f of flags) {
        if (seenRules.has(f.rule)) continue;
        seenRules.add(f.rule);
        score += SEVERITY_WEIGHT[f.severity];
    }
    score = Math.min(100, score);

    const high = flags.filter((f) => f.severity === "high").length;
    const med = flags.filter((f) => f.severity === "medium").length;
    const summary =
        flags.length === 0
            ? "No risky patterns detected. Still review the skill before use."
            : `${high} high / ${med} medium finding(s). Review before approving.`;

    return {
        riskScore: score,
        redFlags: flags,
        summary,
        requiresAcknowledgement: score >= RISK_REFUSE_THRESHOLD,
    };
}
