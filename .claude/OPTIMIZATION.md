# AntoSkills — 优化计划（Optimization Plan）

> 这是后续优化的待办清单，基于对实际代码的审视。按优先级分组。
> 每条都标了 **文件:行号**、问题、影响、建议。先不动手，有时间再逐条做。

---

## P0 — 正确性 bug（会导致错误结果或不一致状态）

### 1. ✅ 已修：Skill 名冲突：不同 skill 落到同一个目录会互相覆盖
**位置**：`src/core/install.ts:116, 231, 286, 430`（都用 `e.source.path.split("/").pop()!` 当目录名）

**修复**：落地目录名改用唯一的 `id`（经 `installDirName` sanitize）。`LockEntry` 新增 `name` 字段记录落地
目录名；`remove`/`sync`/`doctor` 经 `lockedDirName(id, entry)` 读取（无 `name` 的旧 lock 回退到 path 末段，
向后兼容）；`update` 在目录名变化时清理旧链接。offline smoke 新增名冲突断言（两个末段同名 skill 装进各自
id 目录、不互相覆盖、删一个不影响另一个）。

### 2. ✅ 已修：`sync` 的 linkMode 默认值表达式有运算符优先级隐患
**位置**：`src/core/install.ts:286`

**修复**：抽出显式 helper `resolveLinkMode(linkMode, fallback)`，`materialize` 和 `sync` 都改用它。

---

## P1 — 健壮性（生产环境会踩，但不常见）

### 3. GitHub blob 串行拉取，慢
**位置**：`src/core/resolve.ts:72-85`（`for...of` 里逐个 `await fetchBlobText`）

**问题**：一个 skill 有 N 个文件就发 N 次串行请求。多文件 skill（含 references/assets）安装明显变慢。

**影响**：中。用户感知到的"安装卡顿"。

**建议**：并发拉取（`Promise.all` + 并发上限，比如 5），注意 rate-limit 容错。

### 4. 无网络重试 / 退避
**位置**：`src/util/gh.ts:37-60`（`ghGet` 一次失败就抛）

**问题**：瞬时网络抖动、GitHub 5xx 直接失败，没有重试。

**影响**：中。偶发安装失败，用户得手动重来。

**建议**：对 5xx / 网络错误做 2-3 次指数退避重试；对 rate-limit 读 `x-ratelimit-reset` 给出等待提示。

### 5. `sync` / `activateProfile` 中途失败留下部分状态，无回滚
**位置**：`src/core/install.ts:255-294`（sync）、`activateProfile`（先 remove 再 install）

**问题**：`activateProfile` 先移除旧组、再装新组。如果装新组时网络失败，旧组已被删、新组没装上——**项目进入
"空"或半装状态**。`sync` 类似：逐条处理，中途失败前面的已改、后面的没动。

**影响**：中。失败后状态不一致，得 doctor + 手动恢复。

**建议**：`activateProfile` 改为"先装新组成功、再移除旧组"（先加后减），或包一层失败回滚。`sync` 本就幂等
（可重跑），但应在结尾汇总失败项并提示"重跑 sync"。

### 6. 安全扫描规则容易被简单绕过
**位置**：`src/core/scan.ts`（正则规则）

**问题**：纯正则匹配。`curl|sh` 写成 `cur""l | sh`、变量拼接、或换行分割就能绕过。`eval` 同理。这是启发式
扫描的固有局限（我们文档里也声明了"不替代人工 review"）。

**影响**：中（已有人工 gate 兜底，但扫描的威慑力打折）。

**建议**：1) 增加更多变体规则（去引号/反引号/换行后再匹配）；2) 对 `scripts/` 里任何可执行文件**无条件**标
medium（"含可执行脚本"已做，可提权到更显眼）；3) 长期上 AST/语义分析（已在 roadmap）。

### 7. `loadIndex` 远程拉取无超时、无缓存
**位置**：`src/core/registry.ts`（`fetch(ANTOSKILL_INDEX_URL)`）

**问题**：在线索引每次 `recommend` 都重新拉，无超时控制、无本地缓存。索引 URL 挂了或慢，recommend 就卡住。

**影响**：中（在线索引模式下）。

**建议**：加 fetch 超时（如 10s）；本地缓存索引 + TTL（如 15 分钟）；拉取失败时回退到上次缓存或内置种子。

---

## P2 — 质量 / 工程化（不影响功能，但该补）

### 8. 没有 CI / lint
**位置**：`package.json`（无 lint script、无 `.github/workflows/`）

**问题**：公开仓库没有 CI 跑测试、没有 lint。贡献者 PR 无自动校验。

**建议**：加 GitHub Actions（`npm ci && npm test && npm run build`，跑 ubuntu + windows 双平台，因为有
Windows junction 逻辑）；加 ESLint + prettier（或 biome）。

### 9. 测试缺口
**位置**：`test/`

**问题**（对照源码）：
- `install.ts` 的 `sync` / `update` / `activateProfile` **没有独立单元测试**，只在 offline smoke 里走过一遍
  （smoke 不算 CI 里的断言式单测）。
- `gh.ts` 的 rate-limit / 网络错误路径无单测。
- `resolve.ts` 的 MAX_FILES / MAX_TOTAL_BYTES 上限分支无测试。
- `scan.ts` 没有"绕过"场景测试。

**建议**：为上述补 mock-based 单测（fetch 已可 stub，smoke 里的 stub 可复用为 vitest fixture）。

### 10. 索引膨胀后 `loadIndex` 全量读进内存
**位置**：`src/core/registry.ts`

**问题**：索引到几千条时，每次 recommend 全量 parse + 打分。当前 60 条无所谓，规模化后有性能/内存压力。

**建议**：规模大时可分片索引、或预建 tag 倒排。**现在不用做**，记录为规模化时的点。

### 11. `build-index.mjs` 丢失 repo-root 条目（已知）
**位置**：`scripts/build-index.mjs`

**问题**：之前发现的——跳过了 125 个"指向 repo 根、无 /tree/ 路径"的条目，导致候选偏向少数巨型仓。

**建议**：对 repo-root 条目，自动探测仓库里 SKILL.md 的真实位置（git tree API）再生成多条，而不是整个跳过。
这能真正把候选池扩到几百条多样化条目（兑现"高星基本都拿进来"）。

### 12. 多样性只在单次 recommend 内去重，profile/install 无跨调用多样性
**位置**：`src/core/registry.ts`（maxPerRepo 只作用于一次 recommend）

**问题**：低优先。当前够用。

---

## 建议的执行顺序

1. **先做 P0**（#1 名冲突是真 bug，#2 顺手）
2. **再挑 P1 里成本低收益高的**：#4 重试、#5 profile 先加后减、#7 索引缓存超时
3. **P2 的 #8 CI + #9 测试**一起做（CI 跑测试才有意义）
4. **#3 并发拉取**、**#11 build-index 改进**按需
5. AST 扫描（#6 长期）、规模化优化（#10）放最后

## 不做的（明确）
- 远程托管 MCP server（独立大工程，且改变产品形态）
- 复杂的索引后端（静态 JSON + raw URL 已够用）
