// @ts-check
import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
    {
        ignores: ["dist/**", "node_modules/**", "test/**", "scripts/**", "*.config.ts"],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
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
);
