// Shared tag-inference dictionary used by build-index.mjs and enrich-index.mjs.
// keyword (regex, word-boundary-ish) -> tag(s). Order doesn't matter; matches accumulate.

export const TAG_RULES = [
    [/\breact\b/, ["react", "frontend"]],
    [/\bnext\.?js\b/, ["nextjs", "react", "frontend"]],
    [/\bvue\b/, ["vue", "frontend"]],
    [/\bsvelte\b/, ["svelte", "frontend"]],
    [/\bangular\b/, ["angular", "typescript", "frontend"]],
    [/\bsolid(js| )/, ["solid", "frontend"]],
    [/\bastro\b/, ["astro", "frontend"]],
    [/\bremix\b/, ["remix", "react", "frontend"]],
    [/\btailwind\b/, ["tailwind", "css", "frontend"]],
    [/\bshadcn\b/, ["shadcn", "react", "frontend"]],
    [/\bcss\b|\bscss\b/, ["css", "frontend"]],
    [/\bthree\.?js\b|\bwebgl\b/, ["threejs", "3d", "frontend"]],
    [/\bd3\b|\bdataviz\b|data visuali/, ["dataviz", "frontend"]],
    [/\bfrontend\b|\bui\b|\bux\b/, ["frontend", "ui"]],

    [/\bnode\.?js\b|\bnode\b/, ["nodejs", "javascript"]],
    [/\bexpress\b/, ["express", "nodejs", "backend"]],
    [/\bfastify\b/, ["fastify", "nodejs", "backend"]],
    [/\bnest\.?js\b/, ["nestjs", "nodejs", "backend"]],
    [/\bbun\b/, ["bun", "javascript"]],
    [/\bdeno\b/, ["deno", "typescript"]],
    [/\btypescript\b|\bts\b/, ["typescript"]],
    [/\bjavascript\b|\bjs\b/, ["javascript"]],

    [/\bpython\b|\bpy\b/, ["python"]],
    [/\bdjango\b/, ["django", "python", "backend"]],
    [/\bflask\b/, ["flask", "python", "backend"]],
    [/\bfastapi\b/, ["fastapi", "python", "backend"]],
    [/\bpydantic\b/, ["pydantic", "python"]],
    [/\bpandas\b|\bnumpy\b/, ["pandas", "python", "data"]],
    [/\bpytorch\b|\btensorflow\b|\bml\b|machine learning/, ["ml", "python"]],

    [/\bgo\b|\bgolang\b/, ["go"]],
    [/\brust\b/, ["rust"]],
    [/\bruby\b/, ["ruby"]],
    [/\brails\b/, ["rails", "ruby", "backend"]],
    [/\bphp\b/, ["php"]],
    [/\blaravel\b/, ["laravel", "php", "backend"]],
    [/\bjava\b/, ["java"]],
    [/\bkotlin\b/, ["kotlin"]],
    [/\bspring\b/, ["spring", "java", "backend"]],
    [/\bswift\b|\bswiftui\b/, ["swift", "swiftui", "ios"]],
    [/\bios\b/, ["ios"]],
    [/\bandroid\b/, ["android"]],
    [/\bflutter\b|\bdart\b/, ["flutter", "dart"]],
    [/\bc\+\+\b|\bcpp\b/, ["cpp"]],
    [/\bc#\b|\bdotnet\b|\.net\b/, ["dotnet", "csharp"]],
    [/\belixir\b|\bphoenix\b/, ["elixir"]],

    [/\bpostgres\b|\bpostgresql\b/, ["postgres", "database", "sql"]],
    [/\bmysql\b/, ["mysql", "database", "sql"]],
    [/\bsqlite\b/, ["sqlite", "database", "sql"]],
    [/\bmongo(db)?\b/, ["mongodb", "database"]],
    [/\bredis\b/, ["redis", "database"]],
    [/\bprisma\b/, ["prisma", "database", "typescript"]],
    [/\bdrizzle\b/, ["drizzle", "database", "typescript"]],
    [/\bsqlalchemy\b/, ["sqlalchemy", "database", "python"]],
    [/\bsql\b/, ["sql", "database"]],
    [/\bgraphql\b/, ["graphql", "api"]],
    [/\bapi\b|\brest\b/, ["api"]],
    [/\bgrpc\b/, ["grpc", "api"]],

    [/\bdocker\b|\bcontainer\b/, ["docker", "devops"]],
    [/\bkubernetes\b|\bk8s\b/, ["kubernetes", "devops"]],
    [/\bterraform\b/, ["terraform", "iac", "devops"]],
    [/\bpulumi\b/, ["pulumi", "iac", "devops"]],
    [/\bansible\b/, ["ansible", "devops"]],
    [/\baws\b/, ["aws", "cloud"]],
    [/\bgcp\b|google cloud/, ["gcp", "cloud"]],
    [/\bazure\b/, ["azure", "cloud"]],
    [/\bserverless\b|\blambda\b/, ["serverless", "cloud"]],
    [/\bci\/?cd\b|\bpipeline\b/, ["ci", "devops"]],
    [/\bgithub actions?\b/, ["github-actions", "ci", "devops"]],
    [/\bdevops\b/, ["devops"]],
    [/\bcloudflare\b|\bworkers?\b/, ["cloudflare", "cloud"]],

    [/\btest(ing|s)?\b|\be2e\b/, ["testing"]],
    [/\bplaywright\b/, ["playwright", "testing", "e2e"]],
    [/\bcypress\b/, ["cypress", "testing", "e2e"]],
    [/\bvitest\b/, ["vitest", "testing"]],
    [/\bjest\b/, ["jest", "testing"]],

    [/\bmcp\b|model context protocol/, ["mcp"]],
    [/\bllm\b|\bgpt\b|\bclaude\b|\banthropic\b|\bopenai\b/, ["llm", "ai"]],
    [/\blangchain\b/, ["langchain", "llm", "python"]],
    [/\bagent\b/, ["agents", "ai"]],
    [/\brag\b/, ["rag", "llm"]],
    [/\bprompt\b/, ["prompting", "llm"]],

    [/\bgit\b/, ["git"]],
    [/\bsecurity\b|\bvuln\b|\bpentest\b/, ["security"]],
    [/\bperformance\b|\boptimiz/, ["performance"]],
    [/\bn8n\b/, ["n8n", "automation"]],
    [/\bnotion\b/, ["notion"]],
    [/\bstripe\b|\bpayment\b/, ["payments"]],
    [/\bpdf\b/, ["pdf", "documents"]],
    [/\b(docx|word)\b/, ["docx", "documents"]],
    [/\b(xlsx|excel|spreadsheet)\b/, ["xlsx", "documents"]],
    [/\b(pptx|powerpoint|presentation)\b/, ["pptx", "documents"]],
    [/\bseo\b/, ["seo", "marketing"]],
    [/\bmarketing\b/, ["marketing"]],
    [/\bdesign\b/, ["design"]],
];

/** Infer fingerprint tags from arbitrary text (name + description + path segments). */
export function inferTags(text) {
    const hay = String(text).toLowerCase();
    const tags = new Set();
    for (const [re, ts] of TAG_RULES) {
        if (re.test(hay)) ts.forEach((t) => tags.add(t));
    }
    return [...tags];
}
