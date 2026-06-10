import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        include: ["test/**/*.test.ts"],
        environment: "node",
        coverage: {
            provider: "v8",
            include: ["src/**"],
            reporter: ["text", "lcov"],
            // Ratchet upward as coverage grows; CI fails below these.
            thresholds: {
                lines: 75,
                functions: 75,
                statements: 75,
                branches: 70,
            },
        },
    },
});
