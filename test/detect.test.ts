import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectProject } from "../src/core/detect.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => path.join(here, "fixtures", name);

describe("detectProject", () => {
    it("fingerprints a React/Next/TS project", () => {
        const fp = detectProject(fixture("react-app"));
        expect(fp.languages).toContain("typescript");
        expect(fp.languages).toContain("javascript");
        expect(fp.frameworks).toContain("react");
        expect(fp.frameworks).toContain("nextjs");
        expect(fp.tags).toContain("vitest");
        expect(fp.tags).toContain("playwright");
        expect(fp.tags).toContain("tailwind");
        // package manager defaults to npm when no lockfile present
        expect(fp.packageManagers).toContain("npm");
    });

    it("fingerprints a Django/pytest Python project", () => {
        const fp = detectProject(fixture("python-app"));
        expect(fp.languages).toContain("python");
        expect(fp.frameworks).toContain("django");
        expect(fp.tags).toContain("pytest");
        expect(fp.tags).toContain("pandas");
    });

    it("returns a generic fingerprint with a note when nothing is recognized", () => {
        // An empty temp dir with NO root markers in it (or in any tmpdir ancestor):
        // findProjectRoot finds nothing walking up, so it falls back to the start dir itself,
        // and detection yields a genuinely empty fingerprint plus the generic-signal note.
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "anto-detect-"));
        try {
            const fp = detectProject(tmp);
            expect(typeof fp.root).toBe("string");
            expect(fp.root).toBe(path.resolve(tmp)); // did NOT walk up to some ancestor project
            expect(Array.isArray(fp.tags)).toBe(true);
            expect(fp.languages).toEqual([]);
            expect(fp.frameworks).toEqual([]);
            expect(fp.packageManagers).toEqual([]);
            expect(fp.tags).toEqual([]);
            expect(fp.signals).toEqual([
                "no recognized manifest found; recommendations will be generic",
            ]);
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});
