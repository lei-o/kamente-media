# Kmedia · 功能模块开发需求

> **本文是最初的需求稿，部分形态已被实现取代**：M0/M12 里「一份 SPA + DSH 里 iframe」不再成立，
> MCP 出口已按决定移除。落地情况与偏差以 `DEV-NOTES.md`（§2 模块对照、§4 偏差表）为准；
> 接口事实看 `API.md`。

版本：v2（对应界面 `docs/ui/v5.html`、参数规则 `docs/UI-SPEC-v5.md`）
范围：从"能生成"到"能管、能拼、能连"。宿主不止 DSH——同一套能力要在 Trae、Zed、Cursor 等任意 MCP 客户端里可用，对话框里能直接出图，也能随时展开到完整工作台继续编辑（见 M0）。

本文件回答三个问题：**有哪些模块、每个模块要做什么、怎么算做完**。
界面与参数取值以 `UI-SPEC-v5.md` 为准；本文件只管功能、数据、接口、流程。

**现状图例**：`已有` 能在当前代码里工作｜`改造` 有雏形要重做｜`待建` 还没有。

---

## 0. 模块总览

| 编号 | 模块 | 现状 | 一句话 |
|---|---|---|---|
| M0 | 形态与部署 | 待建 | 本地服务 + 网页工作台为主体，MCP 与 DSH 插件都是外壳 |
| M1 | 服务骨架与配置 | 改造 | 起服务、注册工具、读写配置与凭据 |
| M2 | 模型能力表与参数校验 | 待建 | 一份 `MODEL_CAPS`，界面显什么、工具收什么都由它定 |
| M3 | 生成服务 · 图片 | 改造 | 提交、下载、入库，支持 N 张与参考图 |
| M4 | 生成服务 · 视频 | 改造 | 提交任务、轮询、下载、取消、重试 |
| M5 | 任务队列与状态机 | 待建 | 并发控制、进度、取消、失败重试的唯一入口 |
| M6 | 作品索引与产物存储 | 待建 | `works.json` + 目录约定 + 一致性校验 |
| M7 | 本地服务接口 | 待建 | 生成、任务、作品、文件、灵感、收藏的一组 REST 接口 |
| M8 | 编排与合成（ffmpeg） | 待建 | 拼接、过渡、字幕、配乐、导出、进度 |
| M9 | 作品库与收藏 | 待建 | 列表、搜索、筛选、收藏夹、删除 |
| M10 | 灵感库 | 待建 | 内置提示词条目，一键填进工作台 |
| M11 | 工具层契约 | 改造 | 一份定义两个传输：DSH 工具 + MCP 工具 |
| M12 | 工作台界面 | 改造 | 一份 SPA；DSH 里是 iframe 壳 |
| M13 | 设置（一份表单两处用） | 改造 | 插件页和面板「设置」共用 |

依赖关系：M0 → M1 → M2 →（M3/M4 → M5 → M6 → M7）→ M8/M9/M10 → M12；M11 贯穿 M2 之后。

---

## M0 · 形态与部署（本地服务 + MCP + 网页工作台）

**目标**：同一套能力在 DSH、Trae、Zed、Cursor 等任意 MCP 客户端里都能用；对话框里能直接出图、出片，并且随时能展开到完整工作台继续编辑。

**为什么不是二选一**

| 需求 | 只有谁能满足 | 说明 |
|---|---|---|
| 在 Trae / Zed / Cursor 里调工具 | MCP | 这些宿主没有 DSH 插件机制；MCP 是唯一的跨客户端标准 |
| 对话框里直接看到图 | 宿主渲染工具返回值 | Zed 已支持 MCP 工具返回图片，直接显示在 Agent 面板 |
| 展开后完整编辑 | 本地网页 | MCP 协议本身没有 UI 位；MCP Apps 只覆盖 Claude / ChatGPT / VS Code / Cursor，**不含 Trae、Zed** |
| 贴着对话的面板 | DSH 插件 | `conversation.view` 是 DSH 独有的插槽 |

结论：**不是插件和 MCP 二选一。真正的主体是一个本地服务 + 一套网页工作台；MCP 和 DSH 插件都只是它的入口。**

**四个部件**

```
kamente-core      纯 Node，不 import 任何宿主 API
  网关客户端 / MODEL_CAPS / assertParams / 任务队列 / works.json / ffmpeg

kamente-server    本地服务：core + REST（M7 那组接口）+ 托管工作台 SPA
  默认 127.0.0.1:47321

kamente-mcp       MCP 入口（stdio）：把 core 的工具定义接上
  只做校验、投递、返回结果与打开链接，自己不跑队列

kamente-media     DSH 插件（外壳）：注册工具 + 面板 iframe 指向 server
```

**规则**

1. **单实例**：第一个进程启动时绑端口，把 `{port, pid, token}` 写进 state 文件；后面的进程读 state 文件直接 attach，不出现第二个队列。
2. **生命周期独立于宿主**：服务 detached 存活，关掉 Trae / DSH 时正在跑的任务继续；用户随时能用浏览器打开工作台。
3. **配置只有一份**：Key、模型、并发、输出目录都在服务侧。DSH 走自己的凭据库时由服务代理读取，不复制第二份。
4. **工具定义只有一份**：名字统一 `kamente_*`，同一份 schema 同时喂给 DSH 的 `defineTool` 和 MCP 的 tool 注册。
5. **返回值带链接**：生成类工具一律返回 `{ workId, files, urls, openUrl }`，`openUrl` 形如 `http://127.0.0.1:<port>/?work=<id>`，任何宿主都能渲染成可点的链接。
6. **编辑回传靠作品索引**：用户在浏览器里改完 / 重生成，结果写回同一份 `works.json`；agent 用 `kamente_works(latest|id)` 拿到最新版本。闭环不依赖宿主支持任何东西。

**宿主能到什么程度**

| 宿主 | 对话框生成 | 展开编辑 |
|---|---|---|
| Trae / Zed / Cursor | ✅ MCP 工具 | 点 `openUrl` 开浏览器（Zed 还能在对话里直接显示图片） |
| Claude / ChatGPT / VS Code | ✅ | 同上；另可返回 MCP Apps 资源做内嵌预览（增强项，不做也不影响主流程） |
| DSH | ✅ 原生工具卡 | 面板内 iframe，最顺 |

**分发**：`npx @kamente/mcp` 一行配置进任意 MCP 客户端；DSH 走插件目录。同一个 npm 包带 `serve` 与 `mcp` 两个 bin。

**验收**

- [ ] 在 Zed 里配好 `npx @kamente/mcp`，说"画一只猫"，对话里出现图片和一个「打开工作台」链接。
- [ ] 点链接浏览器落在该作品上，改参数重生成，新图回到同一条作品记录。
- [ ] 同时开 DSH 和 Zed 各生成一张，作品库看到两条，并发仍受 `maxConcurrent` 约束（没有两套队列）。
- [ ] 关掉 Trae 后正在跑的视频继续跑完。
- [ ] 再启动第二个进程时复用已有实例，不产生第二个 `works.json` 写者。

---

## M1 · 服务骨架与配置

**目标**：本地服务能单独 `kamente serve` 起来，也能被 DSH 插件或 MCP 入口按需拉起；配置与凭据只有一份，所有宿主共用。

**已有**：`Config` schema（baseURL / apiKeyRef / imageModel / videoModel / imageModels / videoModels / paramStyle / pollIntervalMs / pollTimeoutMs）、凭据读写、`/config` 路由、`probe()`。

**改造点**

0. 把现在塞在 `index.js` 里的网关调用与配置读写抽到 `kamente-core`；插件只留工具注册、面板 iframe 和设置表单。
1. 配置新增 `outputDir`（默认 `kamente-output`）、`ffmpegPath`（空=自动探测）、`maxConcurrent`（默认 4，范围 1–8）、`port`（默认 47321，`0` 表示随机）。
2. `imageModels` / `videoModels` 改为由 M2 的能力表驱动，不再手填字符串数组。
3. 配置变更后，正在跑的任务不重启、不丢；新任务读新配置。
4. 凭据：只存 `apiKey`，不落盘到 `cordis.patch.yml`；日志、错误信息、工具返回值一律不打印 key。

**验收**

- [ ] 全新 profile 下不发任何请求，插件能加载，面板打开显示"未配置通道"并落在「设置」。
- [ ] 在面板「设置」填完 Key → 测试连接成功 → 回工作台能生成。
- [ ] 从插件页改 Key，面板里状态同步为「已保存」。
- [ ] 任何日志/错误都不含 key 明文。

---

## M2 · 模型能力表与参数校验

**目标**：界面上能选的、工具接受的，只能是能力表里的值。

**数据**：`MODEL_CAPS`（结构见 `UI-SPEC-v5.md` §3）。四个模型：`doubao-seedream-5.5` / `5.0`、`doubao-seedance-2.5` / `2.0`。

**功能点**

1. 能力表内置一份（基线），启动时可选地向网关拉一次模型列表：`GET /models`（若网关提供）→ 能对上 id 的合并，对不上的保留内置。
2. 对外暴露 `assertParams(kind, model, params)`：逐字段校验尺寸、时长、数量、格式、种子、首尾帧；失败返回结构化错误（字段、原因、允许值）。
3. `defaults(model)`：新建会话时的默认取值，也用于切模型时的不合法回落。
4. 校验分两层：客户端点按钮时就只显示合法项（第一层），工具入口再校验一次（第二层，防绕过）。

**验收**

- [ ] 传 `seedance-2.0 + duration:16` 在本地被拒，报文 `Seedance 2.0 时长需在 4–15 秒，收到 16`，不发网络请求；`seedance-2.0 + duration:15` 合法。
- [ ] 传不在表里的尺寸被拒，报文列出允许的尺寸。
- [ ] 界面上不会出现模型不支持的选项（抽样 4 个模型逐一检查）。
- [ ] 网关返回的模型能力与内置表不一致时，以网关为准，且界面上能看到最终采用的清单。

---

## M3 · 生成服务 · 图片

**目标**：一次请求生成 1–6 张图，参考图 0–4 张，结果落盘并进入作品库。

**接口**：`POST /api/generate`（本地服务），`kind: 'image'`，body：

```js
{ model, prompt, width, height, format, count, seed?, watermark?, refs?: [workId | dataURL | 绝对路径] }
```

**流程**

1. 校验（M2）→ 建任务（M5）→ `POST /images/generations`（`response_format: 'url'`，n=count，带 `image` 参考图）。
2. 网关是同步接口：拿到 `data[].url|b64_json` 即算成功。
3. 逐张下载到 `<outputDir>/<yyyyMMdd>/<workId>/img-1.png`，b64 直接写文件。
4. 写一条 `works.json` 记录（一个 work 含 N 个文件，`files[]`）。
5. 结果同时返回给工具调用方（聊天框场景）。

**规则**

- 张数 = `count`，一一对应文件名 `img-1..N`；任何一张失败不影响其他张，但整条 work 标 `partial`（新增状态）。
- `size` 用 `{width}×{height}` 转成网关要的 `1920x1080`（小写 x）。
- 参考图先转 data URL（本地路径）或原样（URL），最多 `refMax` 张。
- 不删除远端 URL，只在本地留副本；URL 过期不影响作品。

**验收**

- [ ] 一次 4 张，落盘 4 个文件，作品卡片显示 4 张、像素与所选一致。
- [ ] 参考图 2 张时请求体里是 2 个 image 项；5.0 传 2 张被拒。
- [ ] b64 返回时也能落盘。
- [ ] 其中一张 404 时，其余 3 张仍入库并提示 1 张失败。

---

## M4 · 生成服务 · 视频

**目标**：提交 Seedance 任务，轮询到完成，下载入库；可取消、可重试。

**接口**：`POST /api/generate`（本地服务），`kind: 'video'`，body：

```js
{ model, prompt, width, height, duration, count, seed?, watermark?, firstFrame?, lastFrame? }
```

**流程**

1. 校验 → 建任务 → `POST /contents/generations/tasks`（body 同现有 `createVideo`，参数走 `param_style`）。
2. 拿到 `task_id` 后进入轮询：每 `pollIntervalMs`（默认 5s）查一次，直到 `succeeded|failed|cancelled|expired` 或超过 `pollTimeoutMs`（默认 10min）。
3. 成功 → 下载 mp4 到 `<outputDir>/<yyyyMMdd>/<workId>/video-1.mp4` → 写 works。
4. 失败/超时 → works 标 `failed`，保存网关原始错误，面板显示可重试。
5. 取消 = `POST /tasks/{id}/cancel`，失败则 `DELETE`；随后任务标 `cancelled`，已下载的一半丢不丢由下载阶段决定（未完成则丢弃临时文件）。

**规则**

- `count > 1` 时为每个结果各建一条 work，用 `task_id` 前缀区分。
- 进度：网关不返回百分比时按下式估算 `min(0.9, elapsed / 预估时长)`，预估时长按 45 秒起、超过 5 秒的部分每秒加 10 秒（30 秒约 295 秒），并在成功后跳到 1。
- 轮询期间面板可关闭；任务在后台继续，重开面板从 `works.json` + 内存任务表恢复。
- 进程重启后，内存任务丢失：启动时扫 `works.json` 里 `status: running` 的记录，标为 `interrupted`，提供「重新生成」。

**验收**

- [ ] 提交后 1 秒内界面出现进度，关闭面板再打开仍显示进度。
- [ ] 网关返回 failed 时，界面显示网关原文，重试按钮可用。
- [ ] 取消后网关侧任务确实终止（`kamente_task get` 显示 cancelled）。
- [ ] 杀掉进程重启，未完成任务标 `interrupted`，不产生半截文件。

---

## M5 · 任务队列与状态机

**目标**：所有生成与合成走同一个队列，统一并发、进度、取消、重试。

**数据结构**

```js
{
  id: 't_...', workId: 'w_...', kind: 'image' | 'video' | 'film',
  phase: 'queued' | 'running' | 'downloading' | 'done' | 'failed' | 'cancelled' | 'interrupted',
  progress: 0..1, etaMs: number | null, message: string | null,
  startedAt, endedAt, gatewayTaskId: string | null
}
```

**规则**

- 队列容量：`maxConcurrent`（默认 4，范围 1–8）个任务同时运行；图片与视频共用这个池子，视频单类不超过 4。超出排队，`phase: queued`。
- 同一 work 不允许重复入队（幂等键 = workId）。
- 进度事件：内存事件 + `GET /tasks` 轮询（1s）两路都可用；面板用轮询，工具调用用内存。
- 取消：`queued` 直接移除；`running` 调网关取消；`downloading` 中断 fetch 并删临时文件。
- 重试：新任务复用原参数，生成新 workId，原 work 保留（标 failed/superseded）。

**验收**

- [ ] 同时点 4 次生成视频，只有 2 个在跑，其余显示排队。
- [ ] 取消排队中的任务，不留 works 记录。
- [ ] 进度只增不减、不会在 100% 后回退。

---

## M6 · 作品索引与产物存储

**目标**：所有产出可检索、可恢复、可清理。

**目录约定**

```
<outputDir>/
  20261202/
    w_20261202_140204_ab12/
      img-1.png
      img-2.png
  20261202/
    w_20261202_141530_cd34/
      video-1.mp4
      poster.jpg        ← 首帧抽图，用于卡片缩略图
    w_20261202_150000_ef56/
      film.mp4
      film.srt
```

**`works.json`（<outputDir>/works.json）**

```js
{
  version: 1,
  items: [{
    id: 'w_...', kind: 'image'|'video'|'film', status: 'succeeded'|'partial'|'failed'|'cancelled'|'interrupted',
    source: 'bench'|'chat'|'film',
    prompt, model,
    params: { width, height, duration?, count, seed?, watermark?, format? },
    files: [{ path, bytes, mime, role: 'main'|'poster'|'subtitle' }],
    remoteUrl: string|null, durationSec: number|null, createdAt, updatedAt, error: string|null,
    clips?: string[],            // film
    favorite: boolean, folder: string|null
  }]
}
```

**规则**

- 写入用「读-改-写 + 临时文件 rename」，并发写串行化（单进程锁）。
- **不按时自动清理**：产物是用户自己电脑上的文件，插件不按天数删任何东西。启动时只做一致性校验——记录在、文件不在 → 标 `missing`；文件在、记录不在 → 不处理（用户可能自己拷走了）。
- 列表默认按 `createdAt` 倒序，分页 cursor。
- 缩略图：图片取自身；视频取 `poster.jpg`（ffmpeg 抽首帧，抽图失败则卡片显示占位）。

**验收**

- [ ] 生成后 `works.json` 立刻有记录，字段完整（像素、时长、模型、参数）。
- [ ] 手动删掉一个产物文件，重启后该记录标 `missing`，不报错。
- [ ] 删记录（`mode=record`）后，磁盘文件仍在。
- [ ] 删文件（`mode=files`）后，记录仍在并标 `missing`，文件确实没了。

---

## M7 · 本地服务接口

所有接口挂在本地服务的 `/api` 下。DSH 面板通过 iframe 访问同一份服务，插件自己不再注册媒体路由，避免两套实现。JSON，`no-store`。

| 方法 | 路径 | 用途 | 说明 |
|---|---|---|---|
| GET | `/health` | 探活、版本、实例信息 | M0 |
| GET | `/` · `/assets/*` | 工作台 SPA（静态托管） | M12 |
| GET | `/config` | 读配置 + key 状态 | 已有 |
| POST | `/config` | 存配置 / Key / 清 Key | 已有，扩 outputDir 等 |
| POST | `/test` | 测通道 | 已有 |
| GET | `/caps` | 能力表 + 通道实际可用模型 | M2 |
| POST | `/generate` | 建生成任务 | M3/M4 |
| GET | `/tasks` | 任务列表与进度 | M5 |
| DELETE | `/tasks/:id` | 取消 | M5 |
| POST | `/films` | 建合成任务 | M8 |
| GET | `/works` | 作品列表（kind/q/cursor） | M6 |
| DELETE | `/works/:id?mode=record\|files\|both` | 删记录 / 删文件 / 两者，默认 record | M6 |
| POST | `/works/:id/favorite` | 收藏切换，body `{folder}` | M9 |
| GET | `/favorites` | 收藏列表（folder） | M9 |
| GET | `/ideas` | 灵感条目 | M10 |
| GET | `/file?path=&t=` | 读产物文件，**支持 Range** | 播放/下载 |
| GET | `/ffmpeg` | ffmpeg 探测结果 | M8 |

**安全（硬要求）**

- `/file` 只允许 `outputDir` 真实路径下的文件：`realpath` 后必须以前缀匹配，拒绝 `..`、绝对外链、符号链接逃逸。
- 只接受本机请求：`Host` 必须是 `127.0.0.1:<port>`；写操作（POST/DELETE）还要带 `X-Kamente-Token`（首次启动生成，写进 state 文件），挡住本机其他网页的跨站调用。
- `/file` 允许 `?t=<token>`，因为 `<img>` / `<video>` 带不了自定义头。
- `Content-Type` 按扩展名；视频支持 `Range`（`206 Partial Content`），否则 `<video>` 不能拖动。
- 文件名走 `Content-Disposition` 供下载，不暴露真实磁盘路径。
- `frame-ancestors` 只放行 `http://127.0.0.1:*`（DSH 面板 iframe 需要），避免工作台被任意网站嵌入。

**验收**

- [ ] `/file?path=../../etc/passwd` 返回 403。
- [ ] 播放成片能拖到中段（206 返回）。
- [ ] 不带 token 的 `POST /generate` 返回 401。
- [ ] 所有路由错误统一 `{ ok:false, message }`，不透传堆栈。

---

## M8 · 编排与合成（ffmpeg）

**目标**：把 1–10 段视频接成一条成片，可加过渡、字幕、配乐，导出后可下载。只给一段时就是「剪这条视频」（裁头尾、换尺寸、配乐、字幕），不是拼接。

**前置**：检测 ffmpeg（配置项、PATH、常见安装路径），检测不到时面板提示"找不到 ffmpeg"，合成按钮禁用。

**接口**

```js
POST /films
{ clips: [{ workId, in?, out? }], transition: 'cut'|'fade', transitionSec: 0.3|0.5|1,
  subtitle: { enabled, fontSize: 'small'|'medium'|'large', text?: 每段文案 },
  audio: { music: null|path, keepOriginal: boolean },
  size: 'source'|'1920x1080'|'1280x720' }
```

**规则**

1. 尺寸：所有片段先统一到导出尺寸（`scale` + `pad`，不拉伸变形）；`source` 取第一段的尺寸。
2. 帧率统一 30fps；音频 48k 立体声。
3. 过渡：`cut` 直接拼；`fade` 用 `xfade`，时长 ≤ 最短相邻片段的一半，合成总时长 = Σ时长 − 过渡数×过渡时长。
4. 字幕：`subtitles` 滤镜烧录；文案**由用户逐段手填**，界面上每段一个输入框、编号与片段一致，空着的段不写字幕；字号映射 S/M/L → 28/36/46 px。字幕输入不折叠——有几段就有几行，面板变高就滚动。
5. 配乐：`amix` 与原声混合，配乐音量 0.3，原声关闭时只保留配乐；无原声且无配乐则静音轨。
6. 进度：解析 ffmpeg stderr 的 `time=`，换算成百分比写进任务。
7. 产物：`film.mp4` + `film.srt`，写 works（kind=film，带 clips）。

**验收**

- [ ] 3 段 13 秒合成后时长在 12.5–13.5 秒之间（有过渡时按规则扣减）。
- [ ] 混入 1 段竖屏 + 1 段横屏，导出后画面不变形（有黑边）。
- [ ] 字幕烧录后抽帧能看到字，字号选项生效。
- [ ] 合成中取消，进程被 kill，临时文件清理。
- [ ] ffmpeg 不在时按钮禁用并说明原因。

---

## M9 · 作品库与收藏

**目标**：能找到、能接着用。

**功能点**

1. 列表：分页、按 kind 过滤（全部/视频/图片）、关键词搜 prompt。
2. 卡片动作：加入编排（片段）、用这张做视频（图片）、播放（视频/成片）、下载、收藏、删除。
3. 收藏：星标切换，文件夹（默认「未分组」+ 自建），按工作区隔离（同一 profile 不同 workspace 各自一份）。
4. 删除是**两个动作**，界面上两个独立入口：**移出作品库**（只删索引记录，磁盘文件保留）与**删除文件**（删磁盘文件，记录保留并标 `missing`）。两者都要就给 `both`。界面上这两项放在卡片右下角 `⋯` 菜单里，菜单项写全：**移出作品库 / 文件留在磁盘**、**删除文件 / 作品标为缺失**，不写成含糊的"删除"。
5. 过期：远端 URL 过期但本地有文件 → 不标记过期；本地也没了 → `missing`，动作只剩「重新生成」。

**验收**

- [ ] 搜"咖啡"能命中两条 prompt。
- [ ] 收藏后在收藏页可见，文件夹名随作品卡片显示。
- [ ] 删除后磁盘文件消失、索引消失。
- [ ] 列表滚动加载不重复、不跳项。

---

## M10 · 灵感库

**目标**：不会写提示词的用户，两次点击就能得到一句可用的。

**数据**：内置 JSON（`ideas.json`），每条：

```js
{ id, category: 'camera'|'shot'|'tempo'|'style', title: '缓缓推近', body: '镜头慢慢靠近主体，背景不动，像在观察。', bestFor: 'video', duration: 5 }
```

**功能点**

1. 分类筛选 + 关键词搜索。
2. 「用这句」→ 切到工作台对应模式，把 body 填进提示词框（不覆盖已有内容时追加到末尾，并给一次撤销）。
3. 首版 40 条，四个分类各 8–12 条。

**验收**

- [ ] 点击「用这句」后工作台提示词框内容正确，光标在末尾。
- [ ] 搜索命中标题与正文。
- [ ] 灵感数据可随版本更新，不写进用户目录。

---

## M11 · 工具层契约（一份定义，两个传输）

工具只有一份定义：DSH 的 `defineTool` 和 MCP 的 tool 注册各自套一层薄适配。名字两边一致，用户在哪都念同一个词。

| 工具 | DSH | MCP | 变化 |
|---|---|---|---|
| `kamente_image` | ✅ | ✅ | 参数改 `width/height/format/count/seed/watermark/refs`；走 M3；返回 `{ workId, files, urls, openUrl }` |
| `kamente_video` | ✅ | ✅ | 参数改 `width/height/duration/count/seed/watermark/firstFrame/lastFrame`；走 M4；返回 `{ workId, file, openUrl }` |
| `kamente_render`（新） | ✅ | ✅ | 走 M8 合成，参数同 `POST /films`，返回 `{ workId, file, openUrl }` |
| `kamente_works`（新） | ✅ | ✅ | 列 / 搜 / 取一条；支持 `latest` 与 `since`，给"我刚才改的那张"用 |
| `kamente_task` / `kamente_save` / `kamente_config` | ✅ | ✅ | 保留；`kamente_task` 加 `films` 动作 |

**规则**

- `kamente_render` 与 `kamente_works` 本轮就上，与工作台同批交付。
- 工具入参与 REST 同源，都过 `assertParams`；工具体内不重写业务逻辑，一律调服务。
- 返回值一律带 `workId` 与 `openUrl`：前者让宿主能做后续调用，后者让用户能展开编辑。
- 图片/视频在 MCP 侧用 content block 返回（`image` 类型）；Zed 等支持图片输出的宿主会直接渲染。
- DSH 侧在 `tool.call.toolview` 注册卡片（缩略图 + 尺寸/时长 + 打开工作台），失败回退纯文本，绝不把原始 JSON 丢给普通用户。
- MCP 的 stdout 只跑协议，日志一律走 stderr，否则协议会被打断。

**验收**

- [ ] 在聊天框说"画一只猫"，工具返回 workId 与 openUrl，作品库里出现这条。
- [ ] 工具传非法参数时报中文错误，不请求网关。
- [ ] 工具卡在对话里显示缩略图与两个动作。
- [ ] 在 Zed 里调 `kamente_image`，返回值里既有图片也有 `openUrl`，点开能落到同一张。

---

## M12 · 工作台界面（一份 SPA）

**目标**：五个 tab（作品 / 工作台 / 灵感 / 收藏 / 设置）全部可用，界面与 `UI-SPEC-v5.md` 一致。**只有一份前端实现**：这套 SPA 由本地服务托管，DSH 面板只是指向它的 iframe，不另写一套 React。

**兜底**：若 DSH 的 CSP（`frame-src`）挡住 `127.0.0.1:47321` 的 iframe，改成插件用 `webServer` 托管同一份构建产物、注入 `window.__KAMENTE_API__` 指向本地服务——还是同一份代码，只是挂载方式不同，不存在两套 UI。

**功能点**

1. 工作台三模式（图片 / 视频 / 编排），布局、控件、间距按 UI-SPEC §2、§5。模型切换走 M2 的 `data-m` 机制。
2. 状态机：空 / 排队 / 生成中（进度 + 取消）/ 成功 / 失败（重试）/ 过期 / 缺失。
3. 深链：`?work=<id>` / `?task=<id>` / `?film=<id>`，浏览器直接打开就这么用；DSH 侧把 `openView(...)` 翻译成同一个 URL 传进 iframe。
4. 设置：与 DSH 插件页共用同一个表单组件（M13），只有一处实现；非 DSH 宿主直接在工作台「设置」里改。
5. 主题：SPA 自带一套 token（`v5.html` 里那套，不写死颜色）；`?embed=dsh` 时读宿主的 14 个 alias token 覆盖同名变量，让 DSH 里和 DSH 外看起来是同一个东西。

**验收**

- [ ] 五个 tab 都能进，无空白页、无控制台报错。
- [ ] 生成中关掉面板，重开仍显示该任务的进度（从 `/tasks` 恢复）。
- [ ] 工具卡点进来落在对应作品上。
- [ ] 同一个 URL 在 Chrome 和在 DSH 面板 iframe 里表现一致（布局、主题、交互）。
- [ ] 亮色主题下所有控件对比度 ≥ 4.5:1。

---

## M13 · 设置（一份表单两处用）

**目标**：插件页的 `plugins.row.config` 和面板「设置」是同一份实现。

**做法**：抽出 `SettingsForm` 组件，接收 `{ value, onChange, onSave, onTest }`，两处挂载各自负责取/存（插件页走同一路由）。

**验收**

- [ ] 面板里改的模型，插件页刷新后看到的也是新值。
- [ ] 两处保存逻辑只有一份代码。

---

## 14. 非功能需求

| 项 | 要求 |
|---|---|
| 并发 | 默认 4（可配 1–8），视频单类 ≤ 4，超出排队；合成串行（ffmpeg 重） |
| 超时 | 图片 180s、视频轮询 600s、下载 180s、合成 300s |
| 磁盘 | 单次产物 ≤ 500MB；产物只在用户本地，不按时清理，删除由用户触发 |
| 恢复 | 进程重启后未完成任务标 `interrupted`，可一键重跑 |
| 端口 | 默认 47321，可用 `--port` 覆盖；端口被占先探活，是本软件就复用，否则报错换端口并回写 state |
| 单实例 | 一个队列、一个 `works.json` 写者；第二个进程只 attach，不重复起轮询 |
| 鉴权 | 写操作要 `X-Kamente-Token`，`/file` 走 `?t=`；只认本机 `Host`，拒绝其他 Origin |
| 宿主无关 | `core` 不 import 任何宿主 API；DSH 与 MCP 都只是薄适配层，删掉任一层另一边照常工作 |
| 日志 | 一律 stderr / 本地日志文件，绝不写 stdout（MCP 协议占着） |
| 安全 | key 不落盘明文、不进日志；`/file` 只读 outputDir 内真实路径 |
| 可测 | 每个模块有可注入的假网关（`fetch` 打桩）跑离线测试；服务能起在 `port:0` 便于并行测试 |
| 兼容 | 网关不返回 `progress` 时用估算，不报错 |

---

## 15. 里程碑

| 里程碑 | 内容 | 交付标准 |
|---|---|---|
| **M1 骨架** | M0、M1、M2、M5、M6、M7（生成部分） | 本地服务能起、SPA 能开；能生成图/片，产物落盘、进度可见、能取消 |
| **M2 能拼** | M8 + M7（films、file） | 三段合成一条成片，能播放、能下载 |
| **M3 能管** | M9、M10、M13 | 作品可搜可收可删，灵感能用 |
| **M4 能连** | M11 工具改造、工具卡、深链 | 聊天框生成的作品与面板同一份，点卡片能跳进来 |
| **M5 能外挂** | M11 的 MCP 出口 + `bin` 打包 + 宿主配置说明 | `npx @kamente/mcp` 配进 Zed / Trae，对话框出图，点 `openUrl` 能在浏览器里编辑 |

---

## 16. 已确认的决定

| 问题 | 决定 |
|---|---|
| 产品形态 | 主体是本地服务 + 网页工作台；MCP 与 DSH 插件都是外壳，不是二选一。 |
| 跨宿主编辑 | 不依赖宿主渲染 UI，一律给本地 URL 展开；MCP Apps 只作增强，不做也成立。 |
| 前端实现 | 只有一份 SPA；DSH 面板是 iframe 壳，不另写一套 React。 |
| 并发上限 | 默认 4，可配 1–8；视频单类不超过 4。超出排队。 |
| 产物存储 | 只在用户本地，不做云端保留，也不按天数自动清理。 |
| 删除语义 | 删记录与删文件是两件独立的事，界面两个入口，互不连带。 |
| 新工具 | `kamente_render`、`kamente_works` 本轮一起上。 |
| 字幕文案 | 编排里逐段手填；不自动从 prompt 取。空着的段不写字幕。 |

已确认项不再改动；后续要改需同时更新 `UI-SPEC-v5.md` 与本文件。
