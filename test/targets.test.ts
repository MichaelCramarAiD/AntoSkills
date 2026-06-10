import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectTargets, resolveTargets, ensureSkillsDirGitignore, skillsDir } from "../src/core/targets.js";
import type { TargetTool } from "../src/core/types.js";

let root: string;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "anto-targets-"));
});

afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
});

describe("detectTargets", () => {
    it("returns both targets for an empty project dir", () => {
        expect(detectTargets(root)).toEqual(["claude", "codex"]);
    });

    it("returns only claude when just .claude/ is present", () => {
        fs.mkdirSync(path.join(root, ".claude"));
        expect(detectTargets(root)).toEqual(["claude"]);
    });

    it("returns only codex when just AGENTS.md is present", () => {
        fs.writeFileSync(path.join(root, "AGENTS.md"), "# agents\n");
        expect(detectTargets(root)).toEqual(["codex"]);
    });

    it("returns only codex when just .agents/ is present", () => {
        fs.mkdirSync(path.join(root, ".agents"));
        expect(detectTargets(root)).toEqual(["codex"]);
    });

    it("returns only codex when just .codex/ is present", () => {
        fs.mkdirSync(path.join(root, ".codex"));
        expect(detectTargets(root)).toEqual(["codex"]);
    });

    it("returns both when claude and codex markers are present", () => {
        fs.mkdirSync(path.join(root, ".claude"));
        fs.mkdirSync(path.join(root, ".codex"));
        expect(detectTargets(root)).toEqual(["claude", "codex"]);
    });
});

describe("resolveTargets", () => {
    it("filters invalid strings and falls back to detection when nothing valid remains", () => {
        fs.mkdirSync(path.join(root, ".claude"));
        const r = resolveTargets(root, ["bogus"] as unknown as TargetTool[]);
        expect(r).toEqual(["claude"]);
    });

    it("keeps the valid entries when a list mixes valid and invalid strings", () => {
        const r = resolveTargets(root, ["codex", "bogus"] as unknown as TargetTool[]);
        expect(r).toEqual(["codex"]);
    });

    it("detects when requested is 'auto'", () => {
        fs.mkdirSync(path.join(root, ".agents"));
        expect(resolveTargets(root, "auto")).toEqual(["codex"]);
    });

    it("detects when requested is undefined", () => {
        fs.mkdirSync(path.join(root, ".claude"));
        expect(resolveTargets(root, undefined)).toEqual(["claude"]);
    });

    it("passes an explicit valid list through untouched", () => {
        // Project markers say claude-only, but the explicit request wins.
        fs.mkdirSync(path.join(root, ".claude"));
        expect(resolveTargets(root, ["codex"])).toEqual(["codex"]);
        expect(resolveTargets(root, ["claude", "codex"])).toEqual(["claude", "codex"]);
    });
});

describe("ensureSkillsDirGitignore", () => {
    const expectedBody = [
        "# Managed by antoskill. Skill links/copies are regenerated from skills.lock by `sync`.",
        "# Commit skills.lock (at the project root), not these materialized entries.",
        "*",
        "!.gitignore",
        "",
    ].join("\n");

    it("creates the skills dir and a scoped .gitignore ignoring * but re-including .gitignore", () => {
        const dir = skillsDir(root, "claude");
        expect(fs.existsSync(dir)).toBe(false);

        ensureSkillsDirGitignore(root, "claude");

        expect(dir).toBe(path.join(root, ".claude", "skills"));
        expect(fs.statSync(dir).isDirectory()).toBe(true);
        const gi = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
        expect(gi).toBe(expectedBody);
        const lines = gi.split("\n");
        expect(lines).toContain("*");
        expect(lines).toContain("!.gitignore");
    });

    it("uses .agents/skills for the codex target", () => {
        ensureSkillsDirGitignore(root, "codex");
        const gi = path.join(root, ".agents", "skills", ".gitignore");
        expect(fs.readFileSync(gi, "utf8")).toBe(expectedBody);
    });

    it("is idempotent: a second call neither changes content nor rewrites the file", () => {
        ensureSkillsDirGitignore(root, "claude");
        const gi = path.join(root, ".claude", "skills", ".gitignore");
        const before = fs.readFileSync(gi, "utf8");

        // Push the mtime into the past so any rewrite (even with identical content) would bump it.
        const past = new Date(Date.now() - 60_000);
        fs.utimesSync(gi, past, past);
        const mtimeBefore = fs.statSync(gi).mtimeMs;

        ensureSkillsDirGitignore(root, "claude");

        expect(fs.readFileSync(gi, "utf8")).toBe(before);
        expect(fs.statSync(gi).mtimeMs).toBe(mtimeBefore);
    });

    it("repairs a .gitignore whose content has drifted", () => {
        ensureSkillsDirGitignore(root, "claude");
        const gi = path.join(root, ".claude", "skills", ".gitignore");
        fs.writeFileSync(gi, "totally different\n");

        ensureSkillsDirGitignore(root, "claude");
        expect(fs.readFileSync(gi, "utf8")).toBe(expectedBody);
    });
});
