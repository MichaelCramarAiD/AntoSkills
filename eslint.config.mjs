// @ts-check
import js from "@eslint/js";
import tseslint from "typescript-eslint";
// `globals` is declared as a direct devDependency (package.json); do not rely on
// it being hoisted transitively via eslint — that breaks under eslint 10+.
import globals from "globals";

export default tseslint.config(
    {
        ignores: ["dist/**", "node_modules/**", "*.config.ts"],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        // Plain-JS Node scripts (smoke tests, index build/enrich tooling, this config):
        // give them the Node.js globals so no-undef understands process/console/fetch/etc.
        files: ["**/*.mjs"],
        languageOptions: {
            globals: { ...globals.node },
        },
    },
    {
        rules: {
            // Pragmatic for this codebase: we use a few deliberate `any` casts at the MCP
            // boundary and structured-clone sites. Keep them visible but non-blocking.
            "@typescript-eslint/no-explicit-any": "off",
            // Allow intentionally-unused args prefixed with _.
            "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
            "no-empty": ["warn", { allowEmptyCatch: true }],
        },
    },
    {
        // Tests and maintenance scripts: same base rules, but relaxed to warnings where the
        // patterns are deliberate (require() of fixtures, ts-ignore experiments, etc.) so
        // `eslint .` stays at exit 0 while still surfacing the noise in editors/CI logs.
        files: ["test/**", "scripts/**"],
        rules: {
            "@typescript-eslint/no-require-imports": "warn",
            "@typescript-eslint/ban-ts-comment": "warn",
            "@typescript-eslint/no-non-null-assertion": "off",
            "@typescript-eslint/no-unused-expressions": "warn",
            "no-empty": ["warn", { allowEmptyCatch: true }],
            "no-useless-escape": "warn",
            "no-control-regex": "off",
        },
    },
);
