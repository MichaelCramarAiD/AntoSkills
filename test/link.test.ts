import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { linkSkill, unlinkSkill, resolveLink } from "../src/core/link.js";
import { writeToStore, hashSkill, verifyStoreEntry, integrityOf, hashFromIntegrity } from "../src/core/store.js";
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

describe("store hashing", () => {
    it("is stable and order-independent", () => {
        const a = makeSkill();
        const b = makeSkill();
        b.files = [...a.files].reverse();
        expect(hashSkill(a)).toBe(hashSkill(b));
    });

    it("integrity round-trips", () => {
        const i = integrityOf(makeSkill());
        expect(i.startsWith("sha256-")).toBe(true);
        expect(hashFromIntegrity(i)).toBe(hashSkill(makeSkill()));
    });
});

describe("store + link (real filesystem)", () => {
    it("writes to a store and verifies, then links it so the SKILL.md is readable through the link", () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), "anto-home-"));
        const proj = fs.mkdtempSync(path.join(os.tmpdir(), "anto-proj-"));
        const prevHome = process.env.ANTOSKILL_HOME;
        process.env.ANTOSKILL_HOME = home;
        try {
            const skill = makeSkill();
            const { dir, hashHex } = writeToStore(skill);
            expect(fs.existsSync(path.join(dir, "SKILL.md"))).toBe(true);
            expect(verifyStoreEntry(hashHex)).toBe(true);

            const skillsDir = path.join(proj, ".claude", "skills");
            const res = linkSkill(dir, skillsDir, "demo");
            // On Windows we expect a junction; on POSIX a symlink; copy is an acceptable fallback.
            expect(["junction", "symlink", "copy"]).toContain(res.linkType);

            // The key assertion: the file is reachable THROUGH the materialized entry.
            const through = path.join(skillsDir, "demo", "SKILL.md");
            expect(fs.existsSync(through)).toBe(true);
            expect(fs.readFileSync(through, "utf8")).toContain("name: demo");

            const resolved = resolveLink(skillsDir, "demo");
            expect(resolved.kind).toBe(res.linkType);

            // Unlink removes it cleanly.
            unlinkSkill(skillsDir, "demo");
            expect(fs.existsSync(through)).toBe(false);
        } finally {
            if (prevHome === undefined) delete process.env.ANTOSKILL_HOME;
            else process.env.ANTOSKILL_HOME = prevHome;
            fs.rmSync(home, { recursive: true, force: true });
            fs.rmSync(proj, { recursive: true, force: true });
        }
    });

    it("honors a preferred 'copy' link mode", () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), "anto-home2-"));
        const proj = fs.mkdtempSync(path.join(os.tmpdir(), "anto-proj2-"));
        const prevHome = process.env.ANTOSKILL_HOME;
        process.env.ANTOSKILL_HOME = home;
        try {
            const { dir } = writeToStore(makeSkill());
            const skillsDir = path.join(proj, ".agents", "skills");
            const res = linkSkill(dir, skillsDir, "demo", "copy");
            expect(res.linkType).toBe("copy");
            // a copy is a real directory, not a symlink
            const st = fs.lstatSync(path.join(skillsDir, "demo"));
            expect(st.isSymbolicLink()).toBe(false);
            expect(st.isDirectory()).toBe(true);
        } finally {
            if (prevHome === undefined) delete process.env.ANTOSKILL_HOME;
            else process.env.ANTOSKILL_HOME = prevHome;
            fs.rmSync(home, { recursive: true, force: true });
            fs.rmSync(proj, { recursive: true, force: true });
        }
    });
});
