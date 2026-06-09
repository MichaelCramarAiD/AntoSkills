import { describe, it, expect } from "vitest";
import path from "node:path";
import { normalizeInputPath, findProjectRoot } from "../src/util/paths.js";

const onWindows = process.platform === "win32";

describe("normalizeInputPath (Windows POSIX-path bug fix)", () => {
    it.runIf(onWindows)("converts MSYS drive form /d/Desktop/x to D:\\Desktop\\x", () => {
        expect(normalizeInputPath("/d/Desktop/qingtie")).toBe("D:\\Desktop\\qingtie");
        expect(normalizeInputPath("/c/Users/me/proj")).toBe("C:\\Users\\me\\proj");
    });

    it.runIf(onWindows)("handles backslash MSYS form \\d\\Desktop\\x", () => {
        expect(normalizeInputPath("\\d\\Desktop\\qingtie")).toBe("D:\\Desktop\\qingtie");
    });

    it.runIf(onWindows)("leaves already-Windows paths untouched", () => {
        expect(normalizeInputPath("D:\\Desktop\\qingtie")).toBe("D:\\Desktop\\qingtie");
        expect(normalizeInputPath("D:/Desktop/qingtie")).toBe("D:/Desktop/qingtie");
    });

    it.runIf(onWindows)("handles bare drive form /d", () => {
        expect(normalizeInputPath("/d")).toBe("D:\\");
    });

    it.runIf(onWindows)("does NOT turn /d/Desktop/x into the buggy D:\\d\\Desktop\\x", () => {
        const out = path.resolve(normalizeInputPath("/d/Desktop/qingtie"));
        // The bug produced D:\d\Desktop\qingtie (drive letter demoted to a folder).
        expect(out.toLowerCase()).not.toContain("d:\\d\\");
        expect(out).toBe("D:\\Desktop\\qingtie");
    });

    it("is a no-op for relative paths (both platforms)", () => {
        expect(normalizeInputPath("some/rel/path")).toBe("some/rel/path");
        expect(normalizeInputPath("./x")).toBe("./x");
    });
});

describe("findProjectRoot with POSIX-style input on Windows", () => {
    it.runIf(onWindows)("resolves /d/... to a D:\\... path, never D:\\d\\...", () => {
        // Use a path that almost certainly has no project markers, so it falls back to the
        // normalized absolute path rather than walking into a real repo.
        const root = findProjectRoot("/d/__antoskill_nonexistent_dir__/proj");
        expect(root.startsWith("D:\\")).toBe(true);
        expect(root.toLowerCase()).not.toContain("d:\\d\\");
    });
});
