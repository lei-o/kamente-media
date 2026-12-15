# Kmedia · 前后端契约（实现稿）

对应 `UI-SPEC-v5.md`（界面/参数）与 `DEV-SPEC.md`（模块）。本文件是本地服务的接口事实：
DSH 面板与工具层都按这里读写。（0.2.3 起插件不再托管 SPA / 面板资源，
只代理 `/kamente-media/api/*`；见 `DEV-NOTES.md` §3。0.2.4 起同一个前缀里
多了两条宿主侧就地答复的更新端点，见 §9。）

约定：

- 全部 `application/json; charset=utf-8`，`cache-control: no-store`。
- 失败一律 `{ ok: false, code, message, field?, allowed? }`，`code` ∈
  `invalid_params` / `unauthorized` / `forbidden` / `not_found` / `busy` / `gateway_error` / `internal`。
  参数校验失败直接返回 `invalid_params`（中文 `message` 原样展示），**不请求网关**。
- 写操作（POST/PUT/DELETE）带 `X-Kamente-Token`；`GET /api/file` 用 `?t=<token>`。
  令牌属于**状态目录**（`$KAMENTE_HOME/token`），重启或换窗口都不会变，所以面板不需要跟着
  刷新；`401 unauthorized` 只代表「令牌不对」，不代表服务没起来。
  服务只接受 `Host` 为 `127.0.0.1:<port>` / `localhost:<port>` 的请求。
- 面板调 `/kamente-media/api/*`，插件代理到服务并注入写令牌，浏览器侧拿不到 token；
  文件 URL 由代理把 `/api/file?…` 重写成 `/kamente-media/api/file?…`。代理在服务重启后会
  自动重新定位端口与令牌并重试一次（仅 `401` 与 `ECONNREFUSED`，超时不重试）。

---

## 1. 启动与探测

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/` | 探测文档 `{ ok, name, version, outputDir, hint }`（不是页面） |
| GET | `/health` | `{ ok, version, pid, port, startedAt, outputDir }` |

服务是 API，不是站点：除 `/` 与 `/health` 外的非 `/api/*` 路径一律 404。
界面只有一处——DSH 里的「Kmedia」面板。

## 2. 配置

| 方法 | 路径 | body | 返回 |
|---|---|---|---|
| GET | `/api/config` | — | `{ config, key, caps, outputDir, version }`（不带令牌时 `key.hint` 为空） |
| GET | `/api/config/key` | — | `{ key }`，需要 `x-kamente-token`（明文只有这一条路径会回） |
| POST | `/api/config` | `{ protocol?, baseURL?, imageModel?, videoModel?, outputDir?, ffmpegPath?, maxConcurrent?, paramStyle?, port?, defaultImageCount?, defaultVideoCount?, defaultImageSize?, defaultVideoSize?, watermark?, apiKey?, clearApiKey? }` | `{ ok, config, key, outputDir }` |
| POST | `/api/test` | `{ baseURL, apiKey?, useSaved? }` | `{ ok, status, message }` |

`POST /api/test` 有两道闸：地址必须是 `https:`（**本机** `http://127.0.0.1|localhost|[::1]` 例外，
本机中转站常用 http）；不带 `apiKey` 时要用已保存的 key，必须显式写 `useSaved: true` ——
否则一个「只给地址不给 key」的请求会把已存的 key 发到任意主机去，这曾经是一条现成的外泄路径。

`key` 是凭据的**状态**，不是凭据本身：

```js
{
  configured: true,
  writable: true,
  source: 'file',                    // 'file' | 'env:KAMENTE_API_KEY' | ...
  hint: 'sk-demo*******abcd',        // 真实 key 的头尾各 4 位；不带令牌时是空串
}
```

`hint` 让设置页不必为了画掩码先要明文：面板走宿主的代理，代理会补上 `x-kamente-token`，所以
`GET /api/config` 对它总会带掩码；而直接 `curl` 这个端口拿到的是 `hint: ''`。明文只在用户点开
眼睛那一下由 `GET /api/config/key` 下发，取完立刻显示，不缓存。`outputDir` 是 `outputDir()`
resolve 过的绝对路径（配置里存的可能是相对值），设置页拿它显示「文件到底落在哪」。

`config`：

```js
{
  protocol: 'kamente',               // 'kamente' | 'openai'
  baseURL: 'https://www.kamente.com/api/v3',
  imageModel: 'doubao-seedream-5.5',
  videoModel: 'doubao-seedance-2.5',
  outputDir: 'kamente-output',       // 绝对路径或相对 state 目录
  ffmpegPath: '',
  maxConcurrent: 4,
  paramStyle: 'top',                 // 旧字段：请求始终结构化下发，服务端不再读它
  port: 47321,
  // 以下四个是 0.2.54 及以前的设置项；0.2.55 起工作台按模型官方最低档起步，
  // 生成请求不再读它们。保留字段只为旧配置能正常加载。
  defaultImageCount: 4,
  defaultVideoCount: 1,
  defaultImageSize: '1280x720',
  defaultVideoSize: '1920x1080',
  watermark: false,
}
```

0.2.55 起，图片和视频参数由工作台右侧直接设置：分辨率取模型官方最低档（Seedance 480p、Seedream 1K），
数量 1，时长取官方最小值，水印关。旧接口不带 `resolution`/`ratio` 时也按这套最低档补，而不是读
`defaultImageSize` / `defaultVideoSize`。`openai` 协议没有视频模型。

`protocol` 决定请求长什么样，也决定哪些模型可选（换协议时模型会被换到该协议的第一个）：

| protocol | 图片 | 视频 | 端点 |
|---|---|---|---|
| `kamente` | Seedream 5.5 / 5.0 | Seedance 2.5 / 2.0 | `POST /images/generations`、`POST /contents/generations/tasks` |
| `openai` | GPT Image 1 / mini / DALL·E 3，**以及任何图片模型**（例如网关自己提供的 `doubao-seedream-5.5`） | 无 | `POST /images/generations`、`POST /images/edits` |

`openai` 是**线格式**，不是模型白名单：Kamente 网关自己的 `/v1` 就是 OpenAI 形状、服务的却是 Seedream，
所以两个都能选；点「更新模型」后 `available.image` 收敛成 `GET /models` 真正列出的那些，
当前模型不在其中时面板会跟着换成第一个。

OpenAI 方言的细节：`size` 传 `宽x高`（官方枚举是 `1024x1024`、`1536x1024`、`1024x1536`，DALL·E 3 是
`1792x1024`/`1024×1792`）；`gpt-image-*` 只回 `b64_json` 并接受 `output_format`，**不接受**
`response_format`；`dall-e-*` 相反，只回 `url`、一次一张、不接受参考图；有参考图时走
**multipart `/images/edits`**（`image`，多张用 `image[]`）。`watermark` 不是 OpenAI 字段，但声明了该能力的
模型（Seedream）仍然透传——不传的话网关会盖上「AI生成」角标。视频在 `openai` 协议下直接 400。

`key`：`{ configured, writable, source }`。

## 3. 能力表

| 方法 | 路径 | 返回 |
|---|---|---|
| GET | `/api/caps` | `{ protocol, models: { id: caps }, available: { image: [id], video: [id] }, protocols: { kamente: { image: [caps], video: [caps], baseURL }, openai: { image: [caps(OpenAI 视图)], video: [], baseURL } }, fetchedAt, source }` |
| POST | `/api/caps/refresh` | 同上（会打一次网关 `/models`，失败保留基线） |

`models` 只含**当前协议**的模型；`protocols` 给设置页换协议时立刻换模型用，不用等下一轮保存。
0.2.26 起 `protocols` 各模型的条目带**完整 caps**（openai 侧是 `asOpenAICaps` 视图），
设置页切协议时用它把模型自动匹配到新协议的第一个模型。调用协议由后台按模型自动匹配
（`Gateway.protocolFor`）：OpenAI 原生模型即使在原厂通道下也走 OpenAI 形状，其余模型跟随通道协议。
`baseURL` 保存前会被规范成 base：粘 `…/v1/images/generations`、`…/images/edits`、`…/models` 这类端点
会被截成 `…/v1`（`?query#hash` 一并去掉），存进去的永远是插件自己拼路径的那个基地址。
`protocol` 是这组 caps 描述的是哪套线格式（`kamente`/`openai`），设置页拿它和自己正在编辑的
协议对照——只有两者一致时，才用 `available` 去收窄模型下拉。
`source: 'gateway'` 表示 `available` 来自上一次成功的「更新模型」；此时设置页和
工作台都只列 `available` 里的模型（外加表单里当前那个），避免选到通道根本不认的 id。
`caps` 结构见 `lib/caps.js` / UI-SPEC §3。**界面能显示的取值只来自这里。**

`caps.customSize: true` 表示该模型接受**任意像素**（Seedream 5.5 / 5.0）：`sizes` 只是预设格，
工作台的尺寸行是两个像素输入框，请求只发 `width`/`height`。视频没有这一位——Seedance 只认
`resolution` + `ratio`，像素只做折算。像素的合法区间由 `pixelBounds`（`{ min: 64, max: 8192 }`）界定。

## 4. 生成与任务

`POST /api/generate`

```js
// kind: 'image'（新客户端）
{ kind:'image', model, prompt, resolution:'1K'|'2K'|'4K', ratio:'1:1'|'4:3'|'3:4'|'16:9'|'9:16'|'3:2'|'2:3'|'21:9', format, count, seed?, watermark?, refs?: string[], source?: 'bench'|'chat' }
// kind: 'video'（新客户端）
{ kind:'video', model, prompt, resolution:'480p'|'720p'|'1080p'|'4K', ratio, duration, count, seed?, watermark?, firstFrame?, lastFrame?, source? }
// 旧客户端仍可传 width/height，服务端原样保留
```

`refs` / `firstFrame` / `lastFrame` 取 `workId`、绝对路径或 `data:` URL。
返回 `{ ok, task }`，任务立即入队（`phase: 'queued' | 'running'`）。

`resolution` / `ratio` 缺省时取该模型的官方最低档与默认画幅；`count` 默认 1，`watermark` 默认关，
`duration` 默认 4 秒（官方取值范围：Seedance 2.5 为 4–30 秒，Seedance 2.0 为 4–15 秒）。视频请求体里 `resolution`、`ratio`、`duration` 是**顶层字段**；图片按官方
`size` 发实际像素（例如 2K/1:1 → `2048x2048`）。

尺寸走两条路，优先级固定为：**点名的官方档位**（`resolution`）→ **点名的像素**（`width` + `height`）→
该模型**官方最低档**。用户点名的档位永远不会被替换：不会被像素、不会被保存过的默认值、也不会被最低档
顶掉；两个都传时以档位为准。

只给像素时按提交值原样发：要 `1200×1200` 就发 `size: '1200x1200'`，不会被 `1K/2K` 预设顶成
`2048×2048`（`lib/caps.js` 的 `sizes` 只是面板预填的预设格，不是白名单）。只有两侧落在 `64–8192`
之外、或非正数才在本地 400；奇数边就近取偶数。

**工作台的图片请求只走第二条路**：尺寸就是两个像素输入框，`1K/2K/4K` 只是往里面填数的快捷按钮，
请求体里没有 `resolution`——1:1 的 `1200×1200`、`2048×2048` 是同一条路径。换画幅时保持长边
（1200×900 → 1:1 得 1200×1200），「重新生成」沿用作品里的像素，不会退回某个档位。
视频仍然发 `resolution` + `ratio`（它的接口没有像素字段）；工具与直接调 API 的调用方不受影响，
`resolution` 该传还传，优先级如上。

视频没有像素字段（火山接口只认 `resolution` + `ratio`）：只给像素时按最近的官方档位 + 画幅折算，并且
`params.width/height` 记录的是**折算后真正会渲染的那一对**（`1200×1200` → `1080p` / `1:1` →
记 `1440×1440`），不会写出磁盘上根本没有的尺寸。Seedance 2.5 与 2.0 均支持
480p / 720p / 1080p / 4K；分辨率与画幅对应当前官方输出尺寸表（例如 2.5 的 4K 21:9
是 4398×1886，2.0 的 480p 16:9 是 864×496），不是按短边等比缩放后再取整。

「没指定分辨率」按语义判，不按字段在不在判：`resolution` 省略、`null`、空串、纯空格都算未指定，
一律取该模型官方最低档（Seedream `1K`、Seedance `480p`）；`2k` / `2048` / `1080P` / `2160p` 这类
大小写、空格、像素数写法会被折回官方档位（`2K` / `2K` / `1080p` / `4K`）后按提交值使用；只有填了
该模型没有的档位（如 `3K`）才 400，并在 `allowed` 里列出可选档位。
空白的 `ratio` 同样退回默认画幅。

`POST /api/films`

```js
{ clips: [{ workId, in?, out? }], transition: 'cut'|'fade', transitionSec: 0.3|0.5|1,
  subtitle: { enabled: boolean, fontSize: 'small'|'medium'|'large', texts: string[] },
  audio: { music: string|null, keepOriginal: boolean },
  size: 'source'|'1920x1080'|'1280x720' }
```

`subtitle.texts[i]` 与 `clips[i]` 一一对应，空串表示该段不写字幕。

`clips` 收 1–10 段。只给一段时不走拼接，等于「剪这条视频」：裁头尾、换尺寸、配乐、字幕都照做。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/tasks?since=<ms>` | `{ items: [task] }`，按 `updatedAt` 倒序；`since` 只返回更新过的 |
| GET | `/api/tasks/:id` | `{ task }` |
| DELETE | `/api/tasks/:id` | 取消 → `{ ok, task }` |

`task`：

```js
{
  id: 't_...', workId: 'w_...', kind: 'image'|'video'|'film',
  phase: 'queued'|'running'|'downloading'|'done'|'failed'|'cancelled'|'interrupted',
  progress: 0.42, etaMs: 8000, message: null,
  model, prompt, params: { width, height, count, duration?, format?, seed?, watermark? },
  gatewayTaskId: null, error: null,
  createdAt, updatedAt, startedAt: null, endedAt: null,
  result: { workId, urls: [] } | null,
}
```

进度只增不减；网关不给百分比时按 `min(0.9, elapsed / 预估)` 估算（5 秒约 45 秒，10 秒约 95 秒；10 秒以上每秒再加 10 秒，30 秒约 295 秒）。

## 5. 作品

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/works?kind=&q=&cursor=&limit=` | `{ items: [work], nextCursor }`，`createdAt` 倒序 |
| GET | `/api/works/:id` | `{ work }` |
| DELETE | `/api/works/:id?mode=record\|files\|both` | 默认 `record` → `{ ok, work }` |
| POST | `/api/works/delete` | `{ ids: string[], mode? }` → `{ ok, mode, removed, unknown, bytes }`，默认 `both` |
| POST | `/api/works/:id/favorite` | `{ favorite?: boolean, folder?: string\|null }` → `{ ok, work }` |
| GET | `/api/favorites?kind=video\|prompt&folder=` | `{ items, folders }` |
| POST | `/api/favorites/folders` | `{ name }` → `{ ok, folders }` |
| DELETE | `/api/favorites/folders/:name` | `{ ok, folders }` |

`work`：

```js
{
  id: 'w_20261202_140204_ab12', kind: 'image'|'video'|'film',
  status: 'succeeded'|'partial'|'failed'|'cancelled'|'interrupted'|'missing'|'running',
  source: 'bench'|'chat'|'film',
  prompt, model,
  params: { width, height, count, duration?, format?, seed?, watermark? },
  files: [{ rel, name, bytes, mime, role: 'main'|'poster'|'subtitle'|'music', url, downloadUrl }],
  poster: { rel, url } | null,
  durationSec: 5 | null,
  remoteUrl: null, error: null,
  clips: ['w_...'],          // film
  favorite: false, folder: null,
  createdAt, updatedAt,
}
```

- `files[].url` = `/api/file?path=<rel>&t=<token>`，可直接给 `<img>` / `<video>` —— 那是**面板**
  用的签名地址。工具（`kamente_works` 等）返回的是去掉 `url` / `downloadUrl` 的副本：工具结果会
  进模型上下文和日志，令牌不能跟着走；需要的只是 `rel` 和 `workId`。
- 0.2.44 起不再有 `openUrl`：本地端口只提供 API，那个链接打开也只是一页说明。看作品去 Kmedia 面板。
- 卡片角标用 `params.width × params.height`（真实像素）与 `durationSec`。
- `status: 'missing'` = 记录在、文件不在（启动时校验，用户删文件后也会标）。

### 删除

单条删除保留两种语义（`record` 只摘记录、`files` 只删文件并标 `missing`）；面板上已经没有
单条入口了，它一次选多张走批量接口：

```
POST /api/works/delete  { "ids": ["w_...", "w_..."], "mode": "both" }
→ { ok: true, mode: 'both', removed: ['w_...'], unknown: [], bytes: 20485120 }
```

- `mode` 默认 `both` = 文件与记录一起删，不进回收站；`record` / `files` 与单条一致。
- `bytes` 是这次真正从磁盘上删掉的字节数，面板用它显示「释放 19.5 MB」。
- `unknown` 是请求里给了、但 `works.json` 里没有的 id（已经被删过也算），不算错误。
- 一次最多 200 个；`ids` 为空返回 400。整批只写一次 `works.json`。

### 从对话导入（DSH 附件库）

DSH 对话里用内置出图工具生成的图只进附件库（`~/.dsh/attachments/v1/objects/<aa>/<sha256>`，
没有扩展名），不写 `works.json`，所以作品里看不见。下面三条把选中的附件**复制**进输出目录并登记。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/import/candidates?hours=72&limit=120` | `{ root, since, hours, items: [{ sha, at, bytes, mime, ext, width, height, imported, url }] }` |
| POST | `/api/import` | `{ shas: [sha256] }` → `{ ok, imported: [work], skipped: [{ sha, reason }], total }` |
| GET | `/api/import/thumb?sha=<sha>&t=<token>` | 候选预览原图；只读附件库，不复制 |

- `hours` 默认 72、上限 30 天；候选只含真实图片（按 magic bytes 判定，不看扩展名）。
- `imported: true` = `works.json` 里已有 `importRef === sha` 的记录，面板禁用该卡片。
- `reason` ∈ `already` / `missing` / `not-image`；一次最多 50 个。
- 副本落在 `<outputDir>/<yyyyMMdd>/<workId>/img-1.<ext>`，`createdAt` 取附件自身写入时间，
  `source: 'import'`，`prompt` 为空（对话工具不记录提示词，卡片因此显示「（无提示词）」）。
- 附件根目录可用环境变量 `KAMENTE_IMPORT_DIR` 覆盖（测试用）。

## 6. 文件与输出

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/file?path=<rel>&t=&download=1` | 只允许 `outputDir` 内真实路径；支持 `Range`（206） |
| GET | `/api/ffmpeg` | `{ found, path, version, source, candidates, platform, install, update }` |
| POST | `/api/ffmpeg/install` | 开始一键安装 / 更新，立刻返回 `{ install }`（下载/安装都在后台跑） |
| POST | `/api/output/reveal` | 打开输出目录 → `{ ok }` |

`install` 是安装进度，相位：`idle`（没装过）/ `downloading` / `extracting` / `installing`
（macOS 的 brew 那条路）/ `done` / `error`，带 `{ phase, received, total, message }`（`error` 时
`message` 是一句人话）。设置页那行 ffmpeg 在安装期间每 700ms 读一次 `GET /api/ffmpeg`，把按钮
文案换成「安装中 42%」；装完由服务端把找到的路径写进 `config.ffmpegPath` 并清掉队列里缓存的
探测结果，再跑一次 `detectFfmpeg` 确认。

`POST /api/ffmpeg/install` 的 body 可选 `{ "upgrade": true }`（设置页那个「更新」）：

- **Windows** 强制重新下载 gyan.dev essentials（删掉缓存 zip），并在新包到手后清掉上一次
  解压出来的构建目录 —— 不清的话 `findExe` 可能又把旧的 `ffmpeg.exe` 交回去；
- **macOS** 走 `brew upgrade ffmpeg`（失败再退 `brew install`），**不再**退回 6.1.1 的静态
  构建：拿固定版本去「更新」一个比它新的安装只会降级，所以没有 Homebrew 时直接报错说清楚；
- 两种情况下载失败都不会破坏手上那个能用的 ffmpeg。

`update` 是「有没有新版本」，只看上游：

```json
{ "latest": "9.1", "newer": true, "pending": false, "error": null, "checkedAt": "2026-12-10T14:20:00.000Z" }
```

`latest` 来自 `https://ffmpeg.org/download.html`（所有 `ffmpeg-x.y.z.tar.*` 里最大的那个），
6 小时缓存一次；第一次 GET 只是把请求发出去并回 `pending: true`，面板补一拍再问。断网/被墙
时 `error` 带一句人话、`newer: false`，**按钮灰着但设置页一切照常**。
`newer` 只在「装着 ffmpeg 且上游版本更新」时为真 —— 没装时那一行是「安装」，不是「更新」。

`detectFfmpeg` 的规则（0.2.42 起）：

1. `config.ffmpegPath` 能跑就用它（手填是承诺，不跟别的版本比）；
2. 否则把 `PATH` + 常见位置（Windows 的 `C:\ffmpeg\bin`、`/usr/bin`、`/usr/local/bin`、
   `/opt/homebrew/bin`、`/opt/local/bin`）**全部探测一遍，取版本最高的那个**——装完新版点
   「重新检测」应当看到新版号，而不是 PATH 里先出现的旧版；
3. `candidates` 是探测到的全部候选（选中的排第一），`source` 说明来源（`config` / `path` / `guess`）。
   `platform` 让面板给对占位符，并只在有一键安装的平台上画「安装」。

一键安装按平台分流：**Windows** 下 gyan.dev essentials 静态包（zip 自己解）；**macOS** 先
`brew install ffmpeg`，没有 Homebrew 或 brew 失败就退回 ffmpeg-static 的 darwin 单文件构建
（arm64/x64 按 `process.arch`）；其它平台直接返回 `error` 并提示用包管理器。

## 7. 灵感

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/ideas` | `{ items: [{ id, category, title, body, bestFor, duration }] }` |

`category` ∈ `camera`（镜头怎么走）/ `shot`（拍多远）/ `tempo`（快慢）/ `style`（风格）。

## 8. 面板侧职责

1. 启动：`GET /api/config` → `GET /api/caps` → `GET /api/works` → `GET /api/tasks`。
   配置里没有 key 时直接落在「设置」，顶部一条提示条。
2. 点「生成」：本地先用能力表挡掉非法参数（不可能出现，但要挡），
   然后 `POST /api/generate`；`task` 进队列后开始 1 秒轮询 `GET /api/tasks`，
   进度、取消、失败重试全按 task 的 `phase` 渲染。
3. 完成：按 `result.workId` 拉 `GET /api/works/:id`，结果区换成真图/真片；
   卡片进「作品」。
4. 切模型：`reconcile(model, current)` 的语义（支持的保留、不支持的回落默认、
   模型没有的参数整行移除），见 `lib/caps.js` 注释与 UI-SPEC §6.1。
5. 编排：每段可填起点/终点（秒），留空表示整段；终点必须大于起点、不能超过片段长度，
   前端先挡（不合法时「合成成片」禁用），服务端再校验一次（`400 invalid_params`）。
6. 不显示「合计」这类推导文案；所有尺寸写 `宽×高`，时长写 `秒`。
7. 更新：**只有**面板标题栏右侧的版本胶囊这一个入口。没有更新时它不渲染，标题栏
   保持安静；有新版时出现「新版本 x.y.z」，下载校验完变成「x.y.z 已就绪」。点开是
   更新弹窗（当前/最新、说明、体积、安装指令）。设置页没有「关于」卡——更新不需要
   常驻的配置界面。安装由插件经 `ctx.pluginManager.installBundle` 交给宿主（见 §9）。

## 9. 插件更新（宿主侧，不经本地服务）

四条端点由插件在 `/kamente-media/api` 前缀里**就地答复**，不转发给本地服务：
网关 key 坏了、ffmpeg 没装、服务没起来，都还能查更新。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/kamente-media/api/update/check?force=1` | `{ ok, current, latest, available, notes[], tarball{url,sha256,size}, checkedAt, staged }` |
| GET·POST | `/kamente-media/api/update/download` | 下载并校验 → `{ ok, version, file, sha256, size, installCommand }` |
| GET·POST | `/kamente-media/api/update/install` | 交给宿主的 `pluginManager.installBundle` → `{ ok, started, version, requestId }` |
| GET | `/kamente-media/api/update/status` | `{ ok, install: { ok, version, requestId, startedAt, result }, version }`（面板轮询它） |

- 清单缓存 6 小时（`$KAMENTE_HOME/update.json`），`force=1` 或缺省时由启动那次检查填充。
- `check` 不抛 5xx：失败是 `{ ok:false, code:'offline'|'timeout'|'bad-status'|'bad-manifest'|'not-configured', message }`，
  面板显示「查不到」，标签页照常可用。
- `download` 的错误码：没有新版 `409 no_update`；体积或 sha256 不符 `502 bad_size` / `502 bad_checksum`
  （**不落盘**，`.part` 也不留）；其余 `502`。
- 清单地址：`updateURL` 为空时按 `baseURL` 同源推导 `/media/update/update.json`。
  服务端只是静态目录，规格与发布流程见 `UPDATE.md`。
- 安装由插件转交宿主完成（`pluginManager.installBundle(spec, { requestId })`），
  装完重开窗口让 Host 半侧加载新代码；`/update/install` 立刻返回，进度看 `/update/status`。
