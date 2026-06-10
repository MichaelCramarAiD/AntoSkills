/**
 * Forced-fallback tests for src/core/link.ts: when symlink/junction creation is
 * denied (EPERM), linkSkill must degrade to a recursive copy without touching
 * the store, and unlinkSkill must remove that copy cleanly.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { linkSkill, unlinkSkill, resolveLink } from "../src/core/link.js";
import { writeToStore } from "../src/core/store.js";
import type { ResolvedSkill } from "../src/core/types.js";

function makeSkill(): ResolvedSkill {
    return {
        id: "demo",
        source: { type: "github", repo: "o/r", path: "skills/demo", ref: "main", sha: "abc" },
        files: [
            { path: "SKILL.md", content: "---\nname: demo\ndescription: d\n---\nbody\n", size: 40, binary: false },
            { path: "scripts/run.sh", content: "echo hi\n", size: 8, binary: false },
        ],
    };
}

function denySymlinks(): ReturnType<typeof vi.spyOn> {
    return vi.spyOn(fs, "symlinkSync").mockImplementation(() => {
        throw Object.assign(new Error("EPERM: operation not permitted, symlink"), {
            code: "EPERM",
            errno: -4048,
            syscall: "symlink",
        });
    });
}

describe("linkSkill fallback when symlink/junction creation is denied", () => {
    let home: string;
    let proj: string;
    let prevHome: string | undefined;

    beforeEach(() => {
        home = fs.mkdtempSync(path.join(os.tmpdir(), "anto-fb-home-"));
        proj = fs.mkdtempSync(path.join(os.tmpdir(), "anto-fb-proj-"));
        prevHome = process.env.ANTOSKILL_HOME;
        process.env.ANTOSKILL_HOME = home;
    });

    afterEach(() => {
        vi.restoreAllMocks();
        if (prevHome === undefined) delete process.env.ANTOSKILL_HOME;
        else process.env.ANTOSKILL_HOME = prevHome;
        fs.rmSync(home, { recursive: true, force: true });
        fs.rmSync(proj, { recursive: true, force: true });
    });

    it("falls back to a copy: linkType 'copy', content readable, resolveLink reports 'copy'", () => {
        // Write the store entry BEFORE mocking, so store creation is unaffected.
        const { dir } = writeToStore(makeSkill());
        const spy = denySymlinks();

        const skillsDir = path.join(proj, ".claude", "skills");
        const res = linkSkill(dir, skillsDir, "demo");

        // The symlink path was attempted and failed; the fallback kicked in.
        expect(spy).toHaveBeenCalled();
        expect(res.linkType).toBe("copy");
        expect(res.linkPath).toBe(path.join(skillsDir, "demo"));

        // The materialization is a genuine directory, not any kind of link.
        const st = fs.lstatSync(res.linkPath);
        expect(st.isSymbolicLink()).toBe(false);
        expect(st.isDirectory()).toBe(true);

        // Content reads at the link path, including nested files.
        expect(fs.readFileSync(path.join(res.linkPath, "SKILL.md"), "utf8")).toContain("name: demo");
        expect(fs.readFileSync(path.join(res.linkPath, "scripts", "run.sh"), "utf8")).toBe("echo hi\n");

        // resolveLink classifies it as a copy.
        expect(resolveLink(skillsDir, "demo")).toEqual({ kind: "copy" });

        // The store dir is untouched by the fallback.
        expect(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8")).toContain("name: demo");
        expect(fs.readFileSync(path.join(dir, "scripts", "run.sh"), "utf8")).toBe("echo hi\n");
    });

    it("unlinkSkill on a copy removes the directory (and leaves the store alone)", () => {
        const { dir } = writeToStore(makeSkill());
        denySymlinks();

        const skillsDir = path.join(proj, ".agents", "skills");
        const res = linkSkill(dir, skillsDir, "demo");
        expect(res.linkType).toBe("copy");
        expect(fs.existsSync(path.join(skillsDir, "demo", "SKILL.md"))).toBe(true);

        unlinkSkill(skillsDir, "demo");
        expect(fs.existsSync(path.join(skillsDir, "demo"))).toBe(false);
        expect(resolveLink(skillsDir, "demo").kind).toBe("missing");

        // Removing the copy never reaches into the store.
        expect(fs.existsSync(path.join(dir, "SKILL.md"))).toBe(true);
        expect(fs.existsSync(path.join(dir, "scripts", "run.sh"))).toBe(true);
    });
});
