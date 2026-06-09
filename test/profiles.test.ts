import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readProfiles, writeProfiles, emptyProfiles, getProfile, profilesPath } from "../src/core/profiles.js";

describe("profiles file", () => {
    let root: string;
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "anto-prof-"));
    });
    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    it("returns empty when no file exists", () => {
        const pf = readProfiles(root);
        expect(pf.active).toBeNull();
        expect(pf.profiles).toEqual({});
    });

    it("round-trips through write/read with sorted keys + active", () => {
        const pf = emptyProfiles();
        pf.profiles["frontend"] = ["a", "b"];
        pf.profiles["backend"] = ["c"];
        pf.active = "frontend";
        writeProfiles(root, pf);

        const read = readProfiles(root);
        expect(read.active).toBe("frontend");
        expect(read.profiles["frontend"]).toEqual(["a", "b"]);
        expect(read.profiles["backend"]).toEqual(["c"]);

        const raw = fs.readFileSync(profilesPath(root), "utf8");
        // Within the "profiles" object, backend's key should sort before frontend's key.
        const profilesSection = raw.slice(raw.indexOf('"profiles"'));
        expect(profilesSection.indexOf('"backend"')).toBeLessThan(profilesSection.indexOf('"frontend"'));
        expect(raw.endsWith("\n")).toBe(true);
    });

    it("getProfile throws a helpful error for unknown names", () => {
        const pf = emptyProfiles();
        pf.profiles["x"] = ["a"];
        expect(() => getProfile(pf, "nope")).toThrow(/not found.*Known profiles: x/);
    });

    it("throws on a corrupt profiles file", () => {
        fs.writeFileSync(profilesPath(root), "{ not json");
        expect(() => readProfiles(root)).toThrow(/Corrupt/);
    });
});
