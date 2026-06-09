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

async function ghGet(url: string): Promise<unknown> {
    let res: Response;
    try {
        res = await fetch(url, { headers: headers() });
    } catch (err) {
        throw new GitHubError(`Network error fetching ${url}: ${(err as Error).message}`);
    }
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
    if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new GitHubError(
            `GitHub API ${res.status} for ${url}: ${text.slice(0, 200)}`,
            res.status,
        );
    }
    return res.json();
}

/** Split "owner/name" into its parts, validating shape. */
export function splitRepo(repo: string): { owner: string; name: string } {
    const parts = repo.split("/");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
        throw new GitHubError(`Invalid repo "${repo}", expected "owner/name".`);
    }
    return { owner: parts[0], name: parts[1] };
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

/** Fetch a single blob's UTF-8 content by blob SHA. Returns null for binary-looking blobs. */
export async function fetchBlobText(repo: string, blobSha: string): Promise<string | null> {
    const { owner, name } = splitRepo(repo);
    const data = (await ghGet(`${API}/repos/${owner}/${name}/git/blobs/${blobSha}`)) as {
        content?: string;
        encoding?: string;
    };
    if (data.encoding !== "base64" || typeof data.content !== "string") {
        throw new GitHubError(`Unexpected blob encoding for ${blobSha}.`);
    }
    const buf = Buffer.from(data.content, "base64");
    // Treat blobs containing a NUL byte as binary; we don't decode them as text for scanning.
    if (buf.includes(0)) return null;
    return buf.toString("utf8");
}
