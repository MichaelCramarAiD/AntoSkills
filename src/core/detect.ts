/**
 * Project fingerprinting.
 *
 * Reads a project's manifests and derives a flat, de-duplicated set of tags
 * (languages, frameworks, tools) used to match against the skills index.
 *
 * Pure + synchronous: takes a root, reads files, returns a fingerprint. No network.
 */

import fs from "node:fs";
import path from "node:path";
import { findProjectRoot } from "../util/paths.js";
import type { ProjectFingerprint } from "./types.js";

function readJson(file: string): any | undefined {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
        return undefined;
    }
}

function readText(file: string): string | undefined {
    try {
        return fs.readFileSync(file, "utf8");
    } catch {
        return undefined;
    }
}

function exists(root: string, rel: string): boolean {
    return fs.existsSync(path.join(root, rel));
}

/** Map of dependency name (substring match) -> tag, for JS/TS ecosystems. */
const JS_DEP_TAGS: Array<[RegExp, string]> = [
    [/^react$/, "react"],
    [/^react-dom$/, "react"],
    [/^next$/, "nextjs"],
    [/^vue$/, "vue"],
    [/^svelte$/, "svelte"],
    [/^@angular\/core$/, "angular"],
    [/^solid-js$/, "solid"],
    [/^astro$/, "astro"],
    [/^express$/, "express"],
    [/^fastify$/, "fastify"],
    [/^@nestjs\/core$/, "nestjs"],
    [/^koa$/, "koa"],
    [/^prisma$/, "prisma"],
    [/^@prisma\/client$/, "prisma"],
    [/^drizzle-orm$/, "drizzle"],
    [/^typeorm$/, "typeorm"],
    [/^mongoose$/, "mongodb"],
    [/^tailwindcss$/, "tailwind"],
    [/^vitest$/, "vitest"],
    [/^jest$/, "jest"],
    [/^mocha$/, "mocha"],
    [/^@playwright\/test$/, "playwright"],
    [/^playwright$/, "playwright"],
    [/^cypress$/, "cypress"],
    [/^graphql$/, "graphql"],
    [/^@trpc\/server$/, "trpc"],
    [/^electron$/, "electron"],
    [/^typescript$/, "typescript"],
];

/** Substring matches for Python requirements/pyproject. */
const PY_DEP_TAGS: Array<[RegExp, string]> = [
    [/^django/i, "django"],
    [/^flask/i, "flask"],
    [/^fastapi/i, "fastapi"],
    [/^pytest/i, "pytest"],
    [/^pandas/i, "pandas"],
    [/^numpy/i, "numpy"],
    [/^sqlalchemy/i, "sqlalchemy"],
    [/^pydantic/i, "pydantic"],
    [/^torch/i, "pytorch"],
    [/^tensorflow/i, "tensorflow"],
];

function detectJs(root: string, tags: Set<string>, langs: Set<string>, fw: Set<string>, pm: Set<string>, notes: string[]): void {
    const pkg = readJson(path.join(root, "package.json"));
    if (!pkg) return;
    langs.add("javascript");
    tags.add("javascript");
    notes.push("found package.json");

    const deps: Record<string, string> = {
        ...(pkg.dependencies ?? {}),
        ...(pkg.devDependencies ?? {}),
        ...(pkg.peerDependencies ?? {}),
    };
    const names = Object.keys(deps);
    if (names.includes("typescript") || exists(root, "tsconfig.json")) {
        langs.add("typescript");
        tags.add("typescript");
    }
    for (const name of names) {
        for (const [re, tag] of JS_DEP_TAGS) {
            if (re.test(name)) {
                tags.add(tag);
                // Track the framework-ish ones for display.
                if (!["typescript", "vitest", "jest", "mocha", "playwright", "cypress"].includes(tag)) {
                    fw.add(tag);
                }
            }
        }
    }

    // Package managers by lockfile.
    if (exists(root, "pnpm-lock.yaml")) pm.add("pnpm");
    if (exists(root, "yarn.lock")) pm.add("yarn");
    if (exists(root, "package-lock.json")) pm.add("npm");
    if (exists(root, "bun.lockb")) pm.add("bun");
    if (pm.size === 0) pm.add("npm");
}

function detectPython(root: string, tags: Set<string>, langs: Set<string>, fw: Set<string>, pm: Set<string>, notes: string[]): void {
    const req = readText(path.join(root, "requirements.txt"));
    const pyproject = readText(path.join(root, "pyproject.toml"));
    if (!req && !pyproject) return;
    langs.add("python");
    tags.add("python");
    notes.push(req ? "found requirements.txt" : "found pyproject.toml");

    const haystack = `${req ?? ""}\n${pyproject ?? ""}`;
    for (const line of haystack.split(/\r?\n/)) {
        const dep = line.trim();
        if (!dep || dep.startsWith("#")) continue;
        for (const [re, tag] of PY_DEP_TAGS) {
            if (re.test(dep)) {
                tags.add(tag);
                if (["django", "flask", "fastapi"].includes(tag)) fw.add(tag);
            }
        }
    }
    if (pyproject?.includes("[tool.poetry]")) pm.add("poetry");
    if (exists(root, "Pipfile")) pm.add("pipenv");
    if (exists(root, "uv.lock")) pm.add("uv");
}

function detectOther(root: string, tags: Set<string>, langs: Set<string>, fw: Set<string>, notes: string[]): void {
    if (exists(root, "go.mod")) {
        langs.add("go");
        tags.add("go");
        notes.push("found go.mod");
    }
    if (exists(root, "Cargo.toml")) {
        langs.add("rust");
        tags.add("rust");
        notes.push("found Cargo.toml");
    }
    if (exists(root, "Gemfile")) {
        langs.add("ruby");
        tags.add("ruby");
        const gem = readText(path.join(root, "Gemfile")) ?? "";
        if (/rails/i.test(gem)) {
            tags.add("rails");
            fw.add("rails");
        }
        notes.push("found Gemfile");
    }
    if (exists(root, "composer.json")) {
        langs.add("php");
        tags.add("php");
        const c = readJson(path.join(root, "composer.json"));
        if (c?.require && Object.keys(c.require).some((k) => /laravel/i.test(k))) {
            tags.add("laravel");
            fw.add("laravel");
        }
        notes.push("found composer.json");
    }
    if (exists(root, "pom.xml") || exists(root, "build.gradle") || exists(root, "build.gradle.kts")) {
        langs.add("java");
        tags.add("java");
        notes.push("found a JVM build file");
    }

    // Infra / cross-cutting.
    if (exists(root, "Dockerfile") || exists(root, "docker-compose.yml") || exists(root, "compose.yaml")) {
        tags.add("docker");
        notes.push("found Docker files");
    }
    if (fs.existsSync(path.join(root, ".github", "workflows"))) {
        tags.add("github-actions");
        notes.push("found GitHub Actions workflows");
    }
    if (hasFileWithExt(root, ".tf")) {
        tags.add("terraform");
        notes.push("found Terraform files");
    }
}

function hasFileWithExt(root: string, ext: string): boolean {
    try {
        return fs.readdirSync(root).some((f) => f.endsWith(ext));
    } catch {
        return false;
    }
}

/**
 * Fingerprint the project at `projectRoot` (or discover the root from cwd).
 */
export function detectProject(projectRoot?: string): ProjectFingerprint {
    const root = projectRoot ? findProjectRoot(projectRoot) : findProjectRoot();
    const tags = new Set<string>();
    const languages = new Set<string>();
    const frameworks = new Set<string>();
    const packageManagers = new Set<string>();
    const signals: string[] = [];

    detectJs(root, tags, languages, frameworks, packageManagers, signals);
    detectPython(root, tags, languages, frameworks, packageManagers, signals);
    detectOther(root, tags, languages, frameworks, signals);

    if (tags.size === 0) {
        signals.push("no recognized manifest found; recommendations will be generic");
    }

    return {
        root,
        languages: [...languages].sort(),
        frameworks: [...frameworks].sort(),
        packageManagers: [...packageManagers].sort(),
        tags: [...tags].sort(),
        signals,
    };
}
