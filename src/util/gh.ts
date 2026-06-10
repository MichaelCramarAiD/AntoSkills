/**
 * Minimal GitHub REST API client for fetching skill content.
 *
 * The contract that makes antoskill safe + reproducible lives here:
 *   1. resolveSha()  — turn a branch/tag/sha ref into an immutable commit SHA.
 *   2. listTree()    — read the full recursive tree at that SHA.
 *   3. fetchBlob()   — fetch a single blob (base64) by its blob SHA, content-addressed.
 *
 * Uses Node's built-in fetch (Node >= 20). An optional GITHUB_TOKEN raises rate limits and
 * enables private repos. No git binary is spawned.
 */

const API = "https://api.github.com";

export class GitHubError extends Error {
    constructor(
        message: string,
        readonly status?: number,
        readonly isRateLimit = false,
    ) {
        super(message);
        this.name = "GitHubError";
    }
}

function headers(): Record<string, string> {
    const h: Record<string, string> = {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "antoskill",
    };
    const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
}

/** Tunables for retry/timeout (overridable via env for ops, and in tests). */
const MAX_RETRIES = Number.parseInt(process.env.ANTOSKILL_GH_RETRIES ?? "2", 10); // total attempts = 1 + retries
const REQUEST_TIMEOUT_MS = Number.parseInt(process.env.ANTOSKILL_GH_TIMEOUT_MS ?? "15000", 10);
/** Base backoff; attempt N waits BASE * 2^N (+ jitter). Small so we don't stall the agent. */
const BACKOFF_BASE_MS = 300;

function sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
}

/**
 * GET a GitHub API URL with a per-request timeout and bounded retry on TRANSIENT failures only:
 * network errors, request timeouts, and 5xx. Rate-limits (403 with remaining=0, or 429) and other
 * 4xx are NOT retried — retrying won't help and just wastes the budget. Returns parsed JSON.
 */
async function ghGet(url: string): Promise<unknown> {
    let lastErr: GitHubError | undefined;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        let res: Response;
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
            try {
                res = await fetch(url, { headers: headers(), signal: controller.signal });
            } finally {
                clearTimeout(timer);
            }
        } catch (err) {
            // Network error or timeout (abort) — transient, retry.
            const aborted = (err as Error).name === "AbortError";
            lastErr = new GitHubError(
                aborted ? `Request to ${url} timed out after ${REQUEST_TIMEOUT_MS}ms` : `Network error fetching ${url}: ${(err as Error).message}`,
            );
            if (attempt < MAX_RETRIES) {
                await sleep(BACKOFF_BASE_MS * 2 ** attempt);
                continue;
            }
            throw lastErr;
        }

        // Rate limit: do NOT retry — it won't clear within our backoff window.
        if (res.status === 403 || res.status === 429) {
            const remaining = res.headers.get("x-ratelimit-remaining");
            if (remaining === "0" || res.status === 429) {
                throw new GitHubError(
                    "GitHub API rate limit exceeded. Set GITHUB_TOKEN to raise the limit.",
                    res.status,
                    true,
                );
            }
        }

        // 5xx: transient server-side — retry.
        if (res.status >= 500 && attempt < MAX_RETRIES) {
            lastErr = new GitHubError(`GitHub API ${res.status} for ${url} (server error)`, res.status);
            await sleep(BACKOFF_BASE_MS * 2 ** attempt);
            continue;
        }

        if (!res.ok) {
            const text = await res.text().catch(() => "");
            throw new GitHubError(`GitHub API ${res.status} for ${url}: ${text.slice(0, 200)}`, res.status);
        }
        return res.json();
    }

    // Exhausted retries on a transient error.
    throw lastErr ?? new GitHubError(`Failed to fetch ${url} after ${MAX_RETRIES + 1} attempts`);
}

/** Allowed charset for a repo owner/name segment — also keeps API URLs injection-free. */
const REPO_PART = /^[A-Za-z0-9_.-]+$/;

/** Split "owner/name" into its parts, validating shape and charset. */
export function splitRepo(repo: string): { owner: string; name: string } {
    const parts = repo.split("/");
    if (parts.length !== 2 || !REPO_PART.test(parts[0] ?? "") || !REPO_PART.test(parts[1] ?? "")) {
        throw new GitHubError(`Invalid repo "${repo}", expected "owner/name".`);
    }
    return { owner: parts[0]!, name: parts[1]! };
}

/**
 * Resolve a ref (branch, tag, or sha) to an immutable commit SHA.
 * Uses the commits endpoint, which accepts any ref-ish and returns the resolved commit.
 */
export async function resolveSha(repo: string, ref: string): Promise<string> {
    const { owner, name } = splitRepo(repo);
    const data = (await ghGet(
        `${API}/repos/${owner}/${name}/commits/${encodeURIComponent(ref)}`,
    )) as { sha?: string };
    if (!data.sha) {
        throw new GitHubError(`Could not resolve ref "${ref}" in ${repo} to a commit.`);
    }
    return data.sha;
}

export interface TreeItem {
    path: string;
    type: "blob" | "tree" | "commit";
    sha: string;
    size?: number;
}

/** List the full recursive git tree at a commit SHA. */
export async function listTree(repo: string, sha: string): Promise<TreeItem[]> {
    const { owner, name } = splitRepo(repo);
    const data = (await ghGet(
        `${API}/repos/${owner}/${name}/git/trees/${sha}?recursive=1`,
    )) as { tree?: TreeItem[]; truncated?: boolean };
    if (!data.tree) {
        throw new GitHubError(`Empty tree for ${repo}@${sha}.`);
    }
    if (data.truncated) {
        // Very large repos truncate the recursive listing. Skill repos are small; warn loudly.
        throw new GitHubError(
            `Tree for ${repo}@${sha} was truncated by GitHub (repo too large to list in one call).`,
        );
    }
    return data.tree;
}

/**
 * Fetch a single blob's raw bytes by blob SHA. `text` carries the UTF-8 decoding for text
 * blobs and is null for binary-looking blobs (NUL byte present) — the scanner only reads
 * text, but the store and the integrity hash need the real bytes either way.
 */
export async function fetchBlob(repo: string, blobSha: string): Promise<{ bytes: Buffer; text: string | null }> {
    const { owner, name } = splitRepo(repo);
    const data = (await ghGet(`${API}/repos/${owner}/${name}/git/blobs/${blobSha}`)) as {
        content?: string;
        encoding?: string;
    };
    if (data.encoding !== "base64" || typeof data.content !== "string") {
        throw new GitHubError(`Unexpected blob encoding for ${blobSha}.`);
    }
    const buf = Buffer.from(data.content, "base64");
    return { bytes: buf, text: buf.includes(0) ? null : buf.toString("utf8") };
}

/** Fetch a single blob's UTF-8 content by blob SHA. Returns null for binary-looking blobs. */
export async function fetchBlobText(repo: string, blobSha: string): Promise<string | null> {
    return (await fetchBlob(repo, blobSha)).text;
}
