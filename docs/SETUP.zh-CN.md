<div align="center">

<img src="../assets/AntoSkills.svg" alt="AntoSkills" width="150">

<h2>安装与使用教程</h2>

<p><strong>在 Claude Code 和 Codex 中安装、配置并使用 AntoSkills 所需的全部内容。</strong></p>

[English](./SETUP.md) · [简体中文](./SETUP.zh-CN.md) · [← 返回 README](../README.zh-CN.md)

</div>

---

本教程比 README 更深入。如果你只想要一行命令，看 [安装](../README.zh-CN.md#安装) 即可。如果你想搞清楚
每一个选项 —— token 配置、四种安装方式、所有环境变量、完整工作流、团队/CI 用法和疑难排查 —— 请往下读。

## 目录

- [1. 前置条件](#1-前置条件)
- [2. 获取 GitHub token（推荐）](#2-获取-github-token推荐)
- [3. 安装到 Claude Code](#3-安装到-claude-code)
- [4. 安装到 Codex](#4-安装到-codex)
- [5. 从源码安装（开发）](#5-从源码安装开发)
- [6. 验证连接](#6-验证连接)
- [7. 配置参考](#7-配置参考)
- [8. 你的第一次会话（逐步）](#8-你的第一次会话逐步)
- [9. 团队 & CI 工作流](#9-团队--ci-工作流)
- [10. 配置组（Profiles）](#10-配置组profiles)
- [11. 疑难排查](#11-疑难排查)
- [12. 更新与卸载](#12-更新与卸载)

---

## 1. 前置条件

| 要求 | 为什么 | 检查方式 |
| --- | --- | --- |
| **Node.js ≥ 20** | AntoSkills 依赖 Node 内置的 `fetch` 和现代 ESM。 | `node --version` |
| **npm / npx** | 随 Node 附带；用 `npx -y antoskill` 启动服务。 | `npx --version` |
| **GitHub token** *（推荐）* | skill 内容从 GitHub 抓取；未认证客户端被限制在约 60 次/小时。 | [第 2 节](#2-获取-github-token推荐) |
| **Claude Code 和/或 Codex** | 加载已安装 skill 的宿主 agent。 | — |

> 不需要 `git` 二进制 —— AntoSkills 直接调用 GitHub REST API。安装 skill 无需 clone 任何东西。

---

## 2. 获取 GitHub token（推荐）

发现、预览、安装都会从 GitHub 抓取 skill 内容。没有 token 时你共享匿名限速（约 60 次/小时，按 IP 计），
几次 `recommend` + `install` 就可能用尽。配上 token 可提升到 5,000 次/小时，是性价比最高的可靠性提升。

1. 打开 **GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens**
   （或 [github.com/settings/tokens](https://github.com/settings/tokens)）。
2. 生成一个 token。对于公开的 skill 仓库，**无需任何 scope** —— 默认的只读公开访问就够了。（仅当你索引
   私有 skill 仓库时，才加 `repo` 读权限。）
3. 复制 token。下一节会把它填进 MCP 服务配置。

AntoSkills 会从 **`GITHUB_TOKEN`** 或 **`GH_TOKEN`** 读取 token（按此顺序）。

> **安全提示：** 把 token 当密码对待。优先把它设在各工具的 MCP 配置（见下）或 shell profile 里，而不要
> 提交到任何地方。

---

## 3. 安装到 Claude Code

三种方式，任选其一。

### 方式 A —— CLI（最快）

```bash
claude mcp add antoskill -- npx -y antoskill
```

要同时传入 GitHub token 或其他环境变量，用 `-e`：

```bash
claude mcp add antoskill \
  -e GITHUB_TOKEN=ghp_your_token_here \
  -- npx -y antoskill
```

默认注册在**本地级（local）** —— 只对你自己、且只在当前项目里生效。两个参数可以改变作用域：`-s user`
注册为**用户级**，你的所有项目都可用；`-s project` 注册为**项目级**，会在项目根目录写一个可提交、可与
团队共享的 `.mcp.json`：

```bash
claude mcp add antoskill -s user -- npx -y antoskill      # 所有项目可用
claude mcp add antoskill -s project -- npx -y antoskill   # 可共享的 .mcp.json
```

### 方式 B —— `.mcp.json`（项目级，可共享）

在项目根目录建一个 `.mcp.json` 并提交，团队成员就会自动拿到这个服务：

```json
{
  "mcpServers": {
    "antoskill": {
      "command": "npx",
      "args": ["-y", "antoskill"],
      "env": {
        "GITHUB_TOKEN": "ghp_your_token_here"
      }
    }
  }
}
```

> 如果你要提交 `.mcp.json`，**不要**把真实 token 硬编码进去。要么省掉 `env` 块、依赖 shell 级的
> `GITHUB_TOKEN`，要么引用团队各自在本地设置的环境变量。

### 方式 C —— 用户设置（全局，手动）

如果你偏好手改设置，把同样的 `mcpServers` 块加进 Claude Code 的全局配置即可。方式 A 的 CLI 会替你做这件事。

---

## 4. 安装到 Codex

Codex 从 `~/.codex/config.toml` 读取 MCP 服务。加入：

```toml
[mcp_servers.antoskill]
command = "npx"
args = ["-y", "antoskill"]

# 可选但推荐：
[mcp_servers.antoskill.env]
GITHUB_TOKEN = "ghp_your_token_here"
```

重启 Codex（或开新会话）让它加载新服务。

> **同一个** `SKILL.md` 在两个工具里都能用，所以你可以同时在 Claude Code 和 Codex 注册 AntoSkills ——
> 一次 `install_skills` 调用会把 skill 同时物化进 `.claude/skills/` **和** `.agents/skills/`（Codex 的路径）。

---

## 5. 从源码安装（开发）

要给 AntoSkills 本身改代码，或跑未发布的构建：

```bash
git clone https://github.com/YforC/AntoSkills.git
cd AntoSkills
npm install
npm run build        # 把 TypeScript 编译到 dist/
```

然后让 agent 指向本地构建，而不是 `npx`：

```bash
# Claude Code，在 clone 出来的仓库里：
claude mcp add antoskill -- node ./dist/index.js
```

```toml
# Codex：在 ~/.codex/config.toml
[mcp_servers.antoskill]
command = "node"
args = ["/absolute/path/to/AntoSkills/dist/index.js"]
```

开发时常用脚本：

```bash
npm run dev       # 用 tsx 以 stdio 跑服务（免构建）
npm test          # 单元测试（vitest）
npm run smoke     # 离线全链路测试 + MCP stdio 握手
npm run typecheck # 仅类型检查
npm run lint      # eslint
```

---

## 6. 验证连接

**Claude Code：**

```bash
claude mcp list
```

应能看到 `antoskill` 已列出且已连接。在会话里让 agent *"检测这个项目"*，它应当调用 `detect_project`
工具并报告你的技术栈。

**Codex：** 开一个会话，让 agent *"列出 AntoSkills 的工具"* 或 *"给这个项目推荐 skills"*。如果服务接好了，
`recommend_skills` 工具会运行。

**直接验证服务**（任意平台）—— 它应当往 stderr 打印一行运行信息，然后在 stdin 上等待 JSON-RPC：

```bash
npx -y antoskill
# → antoskill MCP server running on stdio.
# （按 Ctrl-C 退出；它在等待 MCP 客户端）
```

---

## 7. 配置参考

所有配置都通过环境变量，设在 MCP 服务的 `env` 块里（推荐）或你的 shell 里。

### 常用

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `GITHUB_TOKEN` | *（无）* | 提升 GitHub API 限速（60 → 5,000 次/小时）并支持私有 skill 仓库。也接受 `GH_TOKEN`。 |
| `ANTOSKILL_INDEX_URL` | *（内置）* | 在线 `skills.json` 索引的 URL，**也可以是本地文件路径**，替代包内置的索引。见 [在线索引](#在线索引)。 |
| `ANTOSKILL_HOME` | `~/.antoskill` | 内容寻址存储和缓存的根目录。 |
| `ANTOSKILL_MAX_INSTALL` | `8` | 单项目可安装 skill 的上限 —— token 预算保护（见下）。可按环境覆盖。 |

### 进阶 / 调优

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `ANTOSKILL_GH_RETRIES` | `2` | GitHub 瞬时失败（网络、超时、5xx）的重试次数。限速和其他 4xx 永不重试。 |
| `ANTOSKILL_GH_TIMEOUT_MS` | `15000` | 单次 GitHub API 调用的超时。 |
| `ANTOSKILL_INDEX_TIMEOUT_MS` | `10000` | 抓取远程索引的超时。 |
| `ANTOSKILL_INDEX_TTL_MS` | `900000` | 已抓取的远程索引在进程内的缓存时长（15 分钟）。磁盘缓存还会跨进程留存。 |

### 为什么有 `ANTOSKILL_MAX_INSTALL`

Claude Code 和 Codex 在启动时会把**每个已安装 skill 的名字 + 描述**塞进 agent 的上下文，而这个预算有上限
（Codex 约为上下文的 2% / 8000 字符）。超过后描述会被截断、部分 skill 被悄悄丢弃。所以 AntoSkills 的模型是
**候选索引很大、但装进项目的很少**：这个上限（默认 8）让每次会话的加载成本低且无损。如果你某个项目确实需要
更多，给 `install_skills` 传 `allowOverflow: true`，或用这个变量调高上限。

### 在线索引

索引随包内置，但让 AntoSkills 指向一个托管的 `skills.json`，意味着每个用户都能拿到最新精选列表、无需重装：

```bash
claude mcp add antoskill \
  -e ANTOSKILL_INDEX_URL=https://raw.githubusercontent.com/YforC/AntoSkills/main/index/skills.json \
  -e GITHUB_TOKEN=ghp_your_token_here \
  -- npx -y antoskill
```

这样更新索引就只是一次 `git push`。安装仍会把每个 skill 钉死到不可变的 commit SHA，所以索引变化不会改变
已经装好的东西。

`ANTOSKILL_INDEX_URL` 也接受**本地文件路径** —— 一个指向磁盘上 `skills.json` 的绝对路径（适合离线
环境、内部镜像，或测试自定义索引）：

```
ANTOSKILL_INDEX_URL=D:\indexes\skills.json
```

在 Windows 上，MSYS/Git-Bash 风格的路径如 `/d/indexes/skills.json` 会被自动归一化。

---

## 8. 你的第一次会话（逐步）

你通过对 agent 说人话来驱动 AntoSkills。下面是完整流程，并标出每一步背后的工具。**只读**工具可自由运行；
**写入**工具是你的确认闸门。

### 第 1 步 —— 检测项目 *(`detect_project`，只读)*

> *"AntoSkills 检测到这个项目是什么技术栈？"*

服务读取你的清单文件（`package.json`、`pyproject.toml`、`go.mod`、`Cargo.toml` …），返回一份指纹：
语言、框架、包管理器，以及用于匹配的扁平 tag 集合。

### 第 2 步 —— 获取推荐 *(`recommend_skills`，只读)*

> *"给这个项目推荐 skills。"*

返回最匹配的若干项（默认 10，通过 `limit` 最多 50），按 tag 重合度加质量信号（star、活跃度、是否有测试、
是否认证）排序。每一项都会说明**为何匹配**。已安装的 skill 默认排除，除非你要求（`includeInstalled: true`）。

### 第 3 步 —— 信任前先预览 *(`preview_skill`，只读)*

> *"预览 `anthropic-frontend-design`。"*

把索引的 ref 解析成**不可变的 commit SHA**，抓取 skill 的文件，展示它的 `SKILL.md`、文件清单，以及一份
**静态安全扫描**。扫描会标出可执行载荷、外联网络、shell 调用、读取密钥/环境变量、安装钩子、混淆，并给出
风险分（0–100）。你可以预览索引里任意 `id`，也可指定某个 `ref`。

### 第 4 步 —— 安装 *(`install_skills`，写入 —— 你的闸门)*

> *"安装 `anthropic-frontend-design` 和 `anthropic-webapp-testing`。"*

对每个 skill，AntoSkills 会：

1. 把 ref 解析成 commit SHA 并重新扫描。
2. **拒绝任何风险 ≥ 40 的 skill**，除非你传 `acknowledgeRisk: true`。
3. 把内容下载进内容寻址存储（`~/.antoskill/store/<hash>`）。
4. 把它物化进每个目标工具的 skills 目录（链接，无法链接时退回复制）。
5. 把不可变的 **SHA + 内容哈希**写进 `skills.lock`。

目标自动检测：存在 `.claude/` → Claude Code；存在 `.agents/`、`.codex/` 或 `AGENTS.md` → Codex；两者都没有
则**两个都装**。用 `targets: ["claude"]` 或 `["codex"]` 覆盖。用 `linkMode`（`auto` | `junction` |
`symlink` | `copy`）强制某种物化方式。

### 第 5 步 —— 确认装了什么 *(`list_installed`，只读)*

> *"装了哪些 skills？"*

列出 `skills.lock` 里的全部内容，连同钉死的 SHA 和目标。

### 第 6 步 —— 随时体检 *(`doctor`，只读)*

> *"跑一下 AntoSkills 的 doctor。"*

诊断目标工具、存储、断链和 lock 漂移 —— 觉得哪里不对劲时的首选。

---

## 9. 团队 & CI 工作流

AntoSkills 的设计就是让团队拿到**逐字节一致**的 skill：

1. **提交 `skills.lock`**（在项目根目录）。这是事实源 —— 它记录每个 skill 钉死的 SHA、内容哈希、目标和链接类型。
2. **不要提交**物化出来的链接。AntoSkills 会在每个 `.claude/skills/` 和 `.agents/skills/` 里写一个限定范围的
   `.gitignore`，忽略链接但保留 `.gitignore` 本身被跟踪。
3. **同事和 CI 运行 `sync`** *(`sync`，写入)* 从 lockfile 重建出完全相同的 skill：

   > *"同步 AntoSkills。"*

   `sync` 会从钉死的 SHA 重建存储条目和各项目内的链接，并校验存储完整性（用 `verify: false` 关闭）。因为内容
   是内容寻址的，只要存储是热的，这一步**可离线**进行 —— 即使上游仓库之后消失也行。

在 CI 里，注册该服务（或直接跑构建好的 `dist/index.js`）并备好 `GITHUB_TOKEN`，然后在 agent 运行前通过你的
MCP 客户端调用 `sync`。

---

## 10. 配置组（Profiles）

当你想"拥有很多 skill 但不同时加载"（记住 token 预算）时，定义 **profile（配置组）** —— 几个命名的组，按需切换。

- **定义** *(`define_profile`，写入)：*
  > *"定义一个 `frontend` 组，包含 `anthropic-frontend-design`、`anthropic-web-artifacts-builder` 和 `anthropic-webapp-testing`。"*
- **列出** *(`list_profiles`，只读)：*
  > *"定义了哪些组，当前激活的是哪个？"*
- **激活** *(`activate_profile`，写入)：*
  > *"激活 `backend` 组。"* —— 装上该组，并**移除**不属于它的受管 skill，所以项目里始终只有一组。

定义存在项目级的 `antoskill.profiles.json`，可提交：

```json
{
  "active": "frontend",
  "profiles": {
    "frontend": ["anthropic-frontend-design", "anthropic-web-artifacts-builder", "anthropic-webapp-testing"],
    "backend":  ["anthropic-mcp-builder", "anthropic-claude-api"]
  }
}
```

---

## 11. 疑难排查

### "GitHub API rate limit exceeded"（限速）

你撞上了匿名限速。在服务的 `env` 块里设置 `GITHUB_TOKEN`（或 `GH_TOKEN`）
（[第 2 节](#2-获取-github-token推荐)）并重开会话。这是目前最常见的问题。

### 服务没列出 / 连不上

- 确认 `node --version` **≥ 20**。
- 直接跑 `npx -y antoskill` —— 它应当往 stderr 打印 `antoskill MCP server running on stdio.`。如果 `npx`
  报找不到这个包（`404 Not Found`），那么这个包**可能还没发布到 npm** —— 请改为从源码安装
  （[第 5 节](#5-从源码安装开发)），并注册 `node ./dist/index.js`。
- 在 Claude Code 用 `claude mcp list` 复查。在 Codex 确认 `[mcp_servers.antoskill]` 块在
  `~/.codex/config.toml` 里，然后重启。

### 在公司代理后面

AntoSkills 的所有 GitHub 和索引请求都走 Node 内置的 `fetch`，而 Node 的 `fetch` 默认**不**理会
`HTTP_PROXY`/`HTTPS_PROXY` 环境变量 —— 所以在强制代理的网络里，即使 `curl` 能通，抓取也会失败。
可行的办法：

- **Node ≥ 24** 时，在服务的 `env` 块里设 `NODE_USE_ENV_PROXY=1`，让 `fetch` 遵循
  `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY`。
- 把 `ANTOSKILL_INDEX_URL` 指向 `skills.json` 的**内部镜像**，或一个**本地文件路径**
  （见[第 7 节](#7-配置参考)）。
- 注意 `GITHUB_TOKEN` 只能提升限速 —— 代理直接封锁 `api.github.com` 时它帮不上忙。

### skill 装好了，但链接看起来怪怪的（Windows）

在 Windows 上，AntoSkills 把 skill 物化为**目录 junction**（无需管理员权限），junction 建不出来时退回
**复制** —— 在 Windows 上不会尝试符号链接。junction 的行为跟真实目录一样。复制兜底是自动的，但你也可以
显式强制复制：

> *"安装 …，用 linkMode copy。"*

绝不要用会跟随 junction 的通用工具去递归删除它 —— 用 `remove_skill` 或 `sync`，它们能正确处理链接类型。

### "项目根目录"解析到了错误的地方

AntoSkills 通过向上查找已知清单文件（`package.json`、`pyproject.toml`、`go.mod`、`Cargo.toml`、`.git` …）
来确定根目录。如果检测错了，给任意工具传一个明确的绝对 `projectRoot`，例如：

> *"给 `D:\\work\\my-app` 这个项目推荐 skills。"*

（在 Windows 上，MSYS/Git-Bash 风格的路径如 `/d/work/my-app` 会被自动归一化。）

### 某个高风险 skill 被拒绝

这正是安全闸门在起作用 —— 任何评分 **≥ 40** 的 skill 都会被拦。跑 `preview_skill` 阅读具体发现。如果你已经
审阅过并接受风险，带 `acknowledgeRisk: true` 重新安装。

### 撞上安装上限

默认上限是单项目 **8** 个 skill。要么移除不需要的（`remove_skill`），要么调高 `ANTOSKILL_MAX_INSTALL`，
要么用**配置组**切换分组，要么临时传 `allowOverflow: true`。

---

## 12. 更新与卸载

### 把某个 skill 更新到更新的版本 *(`update_skill`，写入)*

> *"把 `anthropic-frontend-design` 更新到最新。"*

解析一个更新的 SHA（默认 `latest`，或指定 `toRef`），**重新扫描**，并重新钉死 `skills.lock`。新版本若变为
高风险，会被拒绝，除非你传 `acknowledgeRisk: true`。

### 移除某个 skill *(`remove_skill`，写入)*

> *"移除 `anthropic-webapp-testing`。"*

从所有目标删除它的链接，并从 `skills.lock` 里去掉它。不再被引用的存储内容会被垃圾回收。

### 移除服务本身

- **Claude Code：** `claude mcp remove antoskill`（或从 `.mcp.json` / 设置里删掉那个块）。
- **Codex：** 从 `~/.codex/config.toml` 删掉 `[mcp_servers.antoskill]` 块。
- **存储：** 删除 `~/.antoskill/`（或你的 `ANTOSKILL_HOME`）以回收缓存内容。

---

<div align="center">

[← 返回 README](../README.zh-CN.md) · [English guide](./SETUP.md)

</div>
