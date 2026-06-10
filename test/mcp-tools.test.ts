/**
 * In-process round-trip tests for the MCP layer: a real McpServer with registerTools(), talked to
 * by a real Client over InMemoryTransport. No child processes, no network (fetch is stubbed to
 * fail so any accidental network call surfaces as a test failure).
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerTools } from "../src/mcp/tools.js";
import { clearIndexCache } from "../src/core/registry.js";

const REACT_FIXTURE = fileURLToPath(new URL("./fixtures/react-app", import.meta.url));

type ToolCallResult = {
    content: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
};

function textOf(r: ToolCallResult): string {
    return r.content.map((c) => c.text ?? "").join("\n");
}

/** Build a server with our tools registered and a client connected to it in-process. */
async function connectClient(): Promise<{ client: Client; server: McpServer }> {
    const server = new McpServer({ name: "antoskill-test", version: "0.0.0" });
    registerTools(server);
    const client = new Client({ name: "test-client", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return { client, server };
}

async function callTool(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolCallResult> {
    return (await client.callTool({ name, arguments: args })) as unknown as ToolCallResult;
}

let home: string;
let proj: string;
let client: Client;
let server: McpServer;
const prevHome = process.env.ANTOSKILL_HOME;
const prevIdx = process.env.ANTOSKILL_INDEX_URL;
const origFetch = globalThis.fetch;

beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "anto-mcp-home-"));
    proj = fs.mkdtempSync(path.join(os.tmpdir(), "anto-mcp-proj-"));
    process.env.ANTOSKILL_HOME = home;

    // A root marker so the temp dir is treated as the project root, and a target dir.
    fs.writeFileSync(path.join(proj, "package.json"), JSON.stringify({ name: "mcp-proj" }));
    fs.mkdirSync(path.join(proj, ".claude"), { recursive: true });

    // Local index file (registry treats non-http values as local paths) listing one fake skill,
    // so the allow-list has content but our "unknown" ids are genuinely not in it.
    const idxPath = path.join(home, "index.json");
    fs.writeFileSync(
        idxPath,
        JSON.stringify({
            indexVersion: 1,
            skills: [
                {
                    id: "demo",
                    name: "demo",
                    description: "d",
                    source: { type: "github", repo: "fixture/repo", path: "skills/demo", ref: "main" },
                    tags: ["typescript"],
                    signals: {},
                },
            ],
        }),
    );
    process.env.ANTOSKILL_INDEX_URL = idxPath;
    clearIndexCache();

    // None of the tested paths should touch the network; make any attempt loud.
    globalThis.fetch = (async () => {
        throw new Error("unexpected network call in mcp-tools.test.ts");
    }) as unknown as typeof fetch;

    ({ client, server } = await connectClient());
});

afterEach(async () => {
    await client.close();
    await server.close();
    globalThis.fetch = origFetch;
    if (prevHome === undefined) delete process.env.ANTOSKILL_HOME;
    else process.env.ANTOSKILL_HOME = prevHome;
    if (prevIdx === undefined) delete process.env.ANTOSKILL_INDEX_URL;
    else process.env.ANTOSKILL_INDEX_URL = prevIdx;
    clearIndexCache();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(proj, { recursive: true, force: true });
});

describe("tools/list", () => {
    it("exposes the 12 tools with correct readOnlyHint annotations", async () => {
        const { tools } = await client.listTools();

        const expectedReadOnly: Record<string, boolean> = {
            detect_project: true,
            recommend_skills: true,
            preview_skill: true,
            list_installed: true,
            doctor: true,
            list_profiles: true,
            install_skills: false,
            remove_skill: false,
            sync: false,
            update_skill: false,
            define_profile: false,
            activate_profile: false,
        };

        expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(expectedReadOnly).sort());
        expect(tools).toHaveLength(12);

        for (const tool of tools) {
            expect(tool.annotations, `annotations missing on ${tool.name}`).toBeDefined();
            expect(tool.annotations!.readOnlyHint, `readOnlyHint on ${tool.name}`).toBe(expectedReadOnly[tool.name]);
        }
    });
});

describe("detect_project", () => {
    it("fingerprints the react fixture and reports react in text + structuredContent", async () => {
        const r = await callTool(client, "detect_project", { projectRoot: REACT_FIXTURE });

        expect(r.isError).toBeFalsy();
        expect(textOf(r).toLowerCase()).toContain("react");

        expect(r.structuredContent).toBeDefined();
        const fp = r.structuredContent as { root: string; frameworks: string[]; languages: string[] };
        expect(fp.frameworks).toContain("react");
        expect(path.resolve(fp.root)).toBe(path.resolve(REACT_FIXTURE));
    });
});

describe("list_installed", () => {
    it("returns a clean result on an empty project", async () => {
        const r = await callTool(client, "list_installed", { projectRoot: proj });

        expect(r.isError).toBeFalsy();
        expect(textOf(r)).toContain("No skills installed.");

        const sc = r.structuredContent as { installed: unknown[]; lockfilePath: string };
        expect(sc.installed).toEqual([]);
        expect(sc.lockfilePath).toContain("skills.lock");
    });
});

describe("install_skills", () => {
    it("reports an unknown id as a per-skill error result, not a protocol error", async () => {
        const r = await callTool(client, "install_skills", {
            projectRoot: proj,
            skills: [{ id: "definitely-not-in-the-index" }],
        });

        // The tool call itself succeeds; the failure is per-skill inside the results.
        expect(r.isError).toBeFalsy();

        const sc = r.structuredContent as { results: Array<{ id: string; status: string; reason?: string }> };
        expect(sc.results).toHaveLength(1);
        expect(sc.results[0]!.id).toBe("definitely-not-in-the-index");
        expect(sc.results[0]!.status).toBe("error");
        expect(sc.results[0]!.reason).toMatch(/not in the skills index/i);
        expect(textOf(r)).toMatch(/not in the skills index/i);

        // Nothing was written: no lockfile, no skill links.
        expect(fs.existsSync(path.join(proj, ".claude", "skills", "definitely-not-in-the-index"))).toBe(false);
    });
});

describe("error guard", () => {
    it("converts a corrupt skills.lock into isError + 'antoskill error:' and the server survives", async () => {
        fs.writeFileSync(path.join(proj, "skills.lock"), "{{{ this is not json");

        const bad = await callTool(client, "list_installed", { projectRoot: proj });
        expect(bad.isError).toBe(true);
        const msg = textOf(bad);
        expect(msg.startsWith("antoskill error:")).toBe(true);
        expect(msg).toMatch(/skills\.lock/);

        // The guard converted the throw — the connection is still alive and usable.
        fs.rmSync(path.join(proj, "skills.lock"));
        const good = await callTool(client, "list_installed", { projectRoot: proj });
        expect(good.isError).toBeFalsy();
        expect(textOf(good)).toContain("No skills installed.");
    });
});
