#!/usr/bin/env node
/**
 * antoskill MCP server entry point.
 *
 * Exposes skill discovery/installation tools over stdio. Register it with Claude Code
 * (`claude mcp add antoskill -- npx -y antoskill`) or Codex (`[mcp_servers.antoskill]` in
 * ~/.codex/config.toml). All logging goes to stderr so it never corrupts the stdio protocol.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerTools } from "./mcp/tools.js";

async function main(): Promise<void> {
    const server = new McpServer({
        name: "antoskill",
        version: "0.1.0",
    });

    registerTools(server);

    const transport = new StdioServerTransport();
    await server.connect(transport);
    // Note: do not write to stdout here — stdout is the JSON-RPC channel.
    process.stderr.write("antoskill MCP server running on stdio.\n");
}

main().catch((err) => {
    process.stderr.write(`antoskill fatal: ${(err as Error).stack ?? String(err)}\n`);
    process.exit(1);
});
