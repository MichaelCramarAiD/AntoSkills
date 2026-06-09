// Boots the built MCP server over stdio and performs a real JSON-RPC handshake:
// initialize -> initialized -> tools/list. Verifies all expected tools are advertised.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const server = path.join(here, "..", "dist", "index.js");

const child = spawn(process.execPath, [server], { stdio: ["pipe", "pipe", "pipe"] });

let buf = "";
const pending = new Map();
let nextId = 1;
function send(method, params) {
    const id = nextId++;
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return new Promise((resolve) => pending.set(id, resolve));
}
function notify(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
}

child.stdout.on("data", (d) => {
    buf += d.toString();
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
            const msg = JSON.parse(line);
            if (msg.id && pending.has(msg.id)) {
                pending.get(msg.id)(msg);
                pending.delete(msg.id);
            }
        } catch {
            /* ignore non-JSON */
        }
    }
});
child.stderr.on("data", (d) => process.stderr.write("[server] " + d.toString()));

const EXPECTED = [
    "detect_project", "recommend_skills", "preview_skill", "list_installed", "doctor",
    "install_skills", "remove_skill", "sync", "update_skill",
    "list_profiles", "define_profile", "activate_profile",
];

try {
    const init = await send("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "smoke-client", version: "0.0.0" },
    });
    console.log("initialize ok:", init.result?.serverInfo?.name, init.result?.serverInfo?.version);
    notify("notifications/initialized", {});

    const list = await send("tools/list", {});
    const names = (list.result?.tools ?? []).map((t) => t.name).sort();
    console.log("tools advertised (" + names.length + "):", names.join(", "));

    const missing = EXPECTED.filter((e) => !names.includes(e));
    const readOnly = (list.result?.tools ?? []).filter((t) => t.annotations?.readOnlyHint).map((t) => t.name);
    console.log("read-only (auto-approvable):", readOnly.sort().join(", "));

    if (missing.length) {
        console.log("MISSING TOOLS:", missing.join(", "));
        process.exitCode = 1;
    } else {
        console.log(`\nMCP HANDSHAKE: ALL ${EXPECTED.length} TOOLS ADVERTISED ✓`);
    }
} catch (e) {
    console.log("handshake error:", e.message);
    process.exitCode = 1;
} finally {
    child.kill();
}
