# Kmedia · 实现记录

对应 `DEV-SPEC.md`（模块）与 `UI-SPEC-v5.md`（界面/参数），接口事实见 `API.md`。
本文件记录**已经落地的代码**、**与需求文档的偏差**、以及**怎么跑、怎么测**。

## 1. 代码结构

```
plugins/kamente-media-dev/
  index.js            DSH 插件：起/挂载本地服务、注册 7 个工具、注册唯一的 API 代理路由
  client.src.js       客户端源码：conversation.view（React 画布）、工具卡、插件页设置
  client.js           DSH 客户端产物：由 client.src.js + panel/ + 样式打包而成（勿手改）
  scripts/build-client.mjs  把上面这些合成一个自包含的 client.js
  panel/              React 画布本身（宿主 React）
    runtime.js        React / API 的注入桥
    data.js           API 客户端 + 尺寸/时间格式化 + reconcile
    store.js          一处状态：配置、能力表、作品、任务轮询、跨 tab 交接
    ui.js             设计系统的原子控件（pills/sizes/slot/modal…）
    theme.css         设计样式的唯一来源（已按 `.kc-root` 作用域写好，直接编辑）
    extra.css         面板专用补充（弹层、进度、播放器、工具卡样式以外的部分）
    app.js            五 tab 外壳
    works.js bench.js cut.js ideas.js favorites.js settings-tab.js settings.js cards.js picker.js
  lib/                本地服务：caps / config / gateway / queue / store / film / server / tools / api-client
  bin/kamente.js      kamente serve（只起服务）| probe
  test/               离线测试 + 两个浏览器 harness + 测试专用静态托管
```

## 2. 模块对照

| 模块 | 状态 | 落地位置 |
|---|---|---|
| M0 形态与部署 | 完成 | 本地服务 + REST 为主体；界面只有 DSH 面板（同源 React）；`kamente serve` 可独立跑服务本体 |
| M1 服务骨架与配置 | 完成 | `lib/server.js`、`lib/config.js`、`bin/kamente.js` |
| M2 能力表与校验 | 完成 | `lib/caps.js`；服务端二次校验，非法参数不请求网关 |
| M3 生成 · 图片 | 完成 | `queue.runImage`：N 张、参考图、b64/URL、逐张落盘 |
| M4 生成 · 视频 | 完成 | `queue.runVideo` + `collectVideo`：轮询、取消、失败原文、首帧封面 |
| M5 任务队列 | 完成 | `lib/queue.js`：`maxConcurrent`、单调进度、取消、重启标记 |
| M6 作品索引 | 完成 | `lib/store.js`：原子写、缺失校验、分页、收藏夹、封面 |
| M7 本地服务接口 | 完成 | `lib/server.js`（全部 REST，含 `/file` Range 与写令牌）+ `lib/proxy.js`（面板代理，服务重启后自愈） |
| M8 编排与合成 | 完成 | `lib/film.js` + `panel/cut.js`（片段级 `in`/`out` 裁剪，真机 2 段 → 9.5 秒 + 烧字幕） |
| M9 作品库与收藏 | 完成 | `/api/works`、`/api/favorites`；面板多选 + 确认后 `POST /api/works/delete` 彻底删除（0.2.23，单条两种语义仍保留在接口里）；`/api/import*` 把对话里的图收进作品（`lib/importer.js` + 作品页「从对话导入」） |
| M10 灵感库 | 完成 | `lib/ideas.json`（40 条）+ `GET /api/ideas` |
| M11 工具层契约 | 完成 | 8 个工具（含 `kamente_update`）+ `tool.call.toolview` 卡片（缩略图 / 真实像素 / 打开画布 / 下载） |
| M12 工作台界面 | 完成 | `panel/`（React，五个 tab、三模式、状态机、跨 tab 交接），打进单个 `client.js` |
| M13 设置一份 | 完成 | `panel/settings.js` 的 `SettingsForm`：面板「设置」与插件页 `plugins.row.config` 同一个组件 |

## 3. 关键决定

1. **面板是宿主里的 React，不是 iframe，而且只发一个自包含脚本。** DSH 的页面跑在自己的
   origin（`dsh-app://app`），客户端插件能拿到的就是一个 `client.js`；插件 HTTP 路由下的文件
   **不会**被当成 ES 模块取回，所以客户端半边一旦在运行时 `import('/kamente-media/panel/…')`，
   浏览器只会得到 `Failed to fetch dynamically imported module`，面板永远不出现。
   因此：`panel/` 仍是可读的 ESM 源码，`scripts/build-client.mjs` 把它和两份样式表打进
   一个 `client.js`（模块注册表 + 内联 CSS），`package.json` 的 `test` 会跑 `--check`
   防止产物过期。宿主的 React 通过 `require('react')` 注入，**不引第二份 React、不走 CDN**。
   0.2.3 删掉了浏览器版 SPA（`web/`）与它的两条静态路由：界面只有面板这一份。
2. **样式只有一份来源。** `panel/theme.css` 就是唯一来源，直接编辑它：每条规则都限定在
   `.kc-root` 作用域内，`--bg`、`--text` 这类通用变量名不会漏进宿主页面，宿主也影响不到面板。
   0.2.3 之前它是从 `web/styles.css` 生成的；SPA 退休后生成步骤一并取消，少一个会漂移的产物。
3. **服务由插件进程内启动，不 detached。** 启动先读 `~/.kamente/instance.json` 探活：已有实例就 attach
   （单实例、单队列），没有才 `listen`。宿主里 `process.execPath` 不是 node，盲目 spawn 会造出第二个队列。
4. **一个路由，不是三个。** 插件只注册 `/kamente-media/api`（代理到服务并注入写令牌）；面板自己的
   JS/CSS 都在 `client.js` 里，不再有 `/kamente-media/panel` 与 `/kamente-media/app` 两条静态路由。
   代理对 **JSON 才做 `/api/file` 前缀重写**，二进制（图片/视频）原样透传，并**重算 `content-length`**
   ——这两条是硬要求：按文本处理会毁掉图片，沿用上游长度会截断重写后的 JSON。
   `Range` 头透传，所以面板里的 `<video>` 能拖拽（实测 206 + `content-range`）。
5. **Token 只在本机。** 只接受 `Host: 127.0.0.1|localhost`；写操作要 `X-Kamente-Token`；
   `/api/file` 用 `?t=`（`<img>` 带不了头），`realpath` 前缀校验拒 `..`。
6. **尺寸即像素。** 图片直接按 `宽×高` 请求网关；视频网关只吃 `ratio`/`resolution`，这里用最大公约数把
   用户选的像素折成精确比例（`1680×720 → 7:3`），界面始终只显示像素。
7. **ffmpeg 可选。** 没有 ffmpeg：视频照常生成，只是没有封面；「合成成片」返回 `501 ffmpeg_missing`，
   设置里显示「找不到」，按钮禁用。检测到的版本显示在设置里（`9.0.2`）。
8. **封面在服务端。** 视频/成片落盘后抽首帧写 `poster.jpg`；卡片缩略图用 `poster`，没有就画渐变 +
   播放符号，绝不把 `.mp4` 塞进 `<img>`。
9. **工具调用统一走 Proxy。** `ApiClient` 的每个方法都经同一个 Proxy 先 `await bind()` 再调用：
   往 `lib/api-client.js` 加方法不需要同步改 `index.js`（以前是 25 个手写包装，漏一个就 `not a function`）。
10. **本机参考图有 10 MB 上限。** 本机文件会被读成 data URL 塞进 JSON 请求体，40 MB 的图会变成
    53 MB 的请求；超限直接拒绝并给出中文原因，而不是让网关去拒。
11. **编排可裁剪。** 每段两个输入框（起点/终点，秒，留空=整段）；终点必须大于起点、不能超过片段长度，
    前端不合法就禁用「合成成片」，服务端再校验一次（`400 invalid_params`），避免 ffmpeg 跑一轮才失败。
12. **更新只做到「已就绪」，安装交回 `plugin_manager`。** 查清单、下载、校验 sha256 都能在插件里做；
    安装不行——DSH 没有把 bundle 管理暴露给插件（Host Service 里没有这一项），插件也改不了自己的
    `dsh.profile.bundles` 条目。所以流程停在「校验过的 tgz + 一条安装指令」，由助手调
    `plugin_manager install_bundle` 完成。面板不画一个按不动的「一键更新」。
    服务端因此是**一个静态目录**（清单 + tgz），不是服务；规格与发布方式见 `UPDATE.md`，
    发布脚本是 `scripts/release.mjs`（sha256/size 由脚本算，禁止手写）。
    两条更新端点在同一个 `/kamente-media/api` 前缀里**就地答复**、不转发给本地服务：
    网关 key 坏了也能查更新，路由数仍然是 1。
13. **版本号只有一处。** `lib/version.js` 从 `package.json` 读版本，`lib/server.js` 不再写死常量；
    更新功能要拿版本做比较，三份副本迟早会说谎。0.2.4 之前 `VERSION = '0.2.3'` 就是第二真源。
14. **更新的界面只有标题栏胶囊。** 0.2.4 曾在设置页加一张「关于」卡，与弹窗共用 `UpdateBody`；
    0.2.5 按你的要求删掉——更新不是配置项，不该占设置页。胶囊现在是唯一入口，而且**只在有东西
    可装时才渲染**（有新版 / 已就绪），没更新、检查中、检查失败都不占位，标题栏保持安静。
    代价：没有「平时手动再查一次」的按钮；启动那次检查 + 6 小时缓存负责发现，要看最新的就重开窗口。
15. **设置页里「只对一个输入框生效」的按钮，跟输入框放同一行。** 0.2.6 起：API Key 输入框 +
    测试连接 + 清除 Key 一行，输出目录输入框 + 打开输出目录 一行；输入框 `flex: 1 1 0; min-width: 0`
    让位，按钮 `flex: 0 0 auto` 不缩（`.btn` 本来就 `white-space: nowrap`）。做法是省掉一整行
    空白，卡片高度因此对齐（通道 221px、默认参数/输出 184px）。对整张卡生效的动作（拉取通道里
    可用的模型）不硬塞进输入行——它没有对应的单个输入框，仍独占一行并右侧带计数。
16. **写令牌按状态目录持久化，不是每次启动换一个。** 令牌原先在 `Service` 构造时随机生成，
    而「保存设置」会重写 `cordis.patch.yml` → DSH 就地重载插件 → 服务停掉再起 → 新令牌。
    结果：你刚点完保存、紧接着点「测试连接」，旧路由闭包还拿着旧令牌打到新服务上，得到
    `401 缺少或错误的 X-Kamente-Token`（实测证据：`cordis.patch.yml` 与 `instance.json` 的
    时间戳同为 10:34:51，说明保存那一下也重启了服务）。现在令牌存在 `$KAMENTE_HOME/token`
    （0600），重启、CLI 第二个进程、窗口重开都沿用同一个；`instance.json` 仍然记录端口和令牌，
    供 attach 用。
17. **API Key 有两个可能的家，选择不能取决于「apply 那一刻」。** 插件原先只在 `apply` 时读
    一次 `ctx.get('credentials')`：那一瞬间凭据服务还没注册，就把 key 写进 `$KAMENTE_HOME/api-key`；
    重载后凭据服务在了，只查凭据存储，于是面板说「已保存」、服务却说「还没有配置 API Key」。
    现在**每次调用**都重新问一次服务：读先凭据存储、再文件；写先凭据存储、**回读校验**，
    没存进去才落文件；清除两边都清。两个后端因此互为兜底，而不会互相说谎。
18. **版本号每次响应都重读，不缓存成常量。** DSH 换版是「就地重载」，没改动的模块会保留旧实例；
    0.2.7 装好后服务仍然自称 0.2.6，更新检查就会永远报「有新版本」。`lib/version.js` 按
    `package.json` 的 mtime 失效缓存，`lib/server.js` 用 `version()` 在每次响应时读取。
19. **代理遇到重启会自动重定位，但只重试安全的两种失败。** `401`（请求没被执行）和
    `ECONNREFUSED`（没人监听）各重试一次；超时、500 一律原样返回——一次可能已经在跑的生成
    不能再来一遍。见 `lib/proxy.js`。
20. **点素材就放大，视频在原地点一下播放/暂停。** `cards.js` 的 `Lightbox` 是唯一的大图/
    大视频视图：缩略图右上（作品卡是整块缩略图）各有 `expand` 按钮；视频用原生 `controls`
    保证进度条、音量、全屏都在，同时点画面自己 toggle 播放/暂停；一张作品有多张图时 `←/→`
    翻页，`Esc` 或点空白关闭。两个布局坑记一下：媒体区必须是
    `grid-template: minmax(0,1fr) / minmax(0,1fr)`（自动行会按视频原尺寸撑开，`height:100%`
    于是夹不住，信息条会被顶出屏幕）；按钮里的图标要 `box-sizing: content-box`，否则
    `border-box` 把 14px 的图标盒连同 7px padding 一起吃光，只剩一个黑点。
21. **工作台默认落在「图片」。** `initialMode` 从 `vid` 改成 `img`（`client.src.js`、
    `panel/app.js`、`panel/store.js` 三处默认值同改）。图片是最常用的一档，进工作台先看到
    图片表单；从「用这张做视频」进来时仍由 `seedBench({ mode: 'vid' })` 切到视频。
22. **对话里出的图要能「导入」进作品，不能只靠约定。** 0.2.9 曾把「以后出图直接走 Kmedia」
    当成解法，即对话里改用插件工具 `kamente_image`。这条路不可靠：出图常常发生在**别的会话/
    工作区**，驱动出图的是那个会话的助手，它照样会用内置 `generate_images`（实测：13:01–13:02
    三张 JFIF 进了 `~/.dsh/attachments/v1/objects`，`works.json` 一条没加）。所以 0.2.10 在
    插件里兜底：作品页「从对话导入」→ `GET /api/import/candidates` 扫附件库、`POST /api/import`
    复制进输出目录并登记。三条原则：**只复制不移动**（附件库是 DSH 的，删了会影响对话历史）；
    **按 magic bytes 认图片**（附件没有扩展名，且截图/上传也在这个库里，靠 `.png` 猜会全错）；
    **`importRef = sha256` 做幂等**（再点一次是 `already`，不会出现两张一样的卡）。候选默认 72 小时
    窗口、只列图片、已在画布的置灰，避免把几个月的素材一次性灌进来。`prompt` 留空——对话工具
    不记录提示词，编一个假的只会误导「重新生成」。
23. **协议是一等公民：`protocol` 决定方言，也决定模型面。** 0.2.14 加了 `openai`：`/images/generations`
    文生图、`/images/edits` 传参考图（multipart）。三个坑都记一下。① `gpt-image-*` **不接受**
    `response_format`（只回 `b64_json`），`dall-e-*` 反过来只回 `url`、并且一次只能一张——所以
    请求体按模型前缀分叉，不是按协议一刀切。② 尺寸是 OpenAI 的枚举，不是任意像素：能力表就是
    它的镜像，`assertParams` 仍然在本地挡。③ 换协议必须同时换模型，否则表单里选着豆包、请求发到
    `/images/edits` 里的模型名却是 `doubao-*`；`normalizeConfig` 里统一兜底（模型不属于当前协议就
    落回该协议的第一个），设置页的「接口协议」也用 `/api/caps` 的 `protocols` 立刻换下拉项。
    视频在 `openai` 下没有兄弟端点：工作台的「视频」档直接置灰、服务端 400 说清楚原因，而不是让
    空模型 id 去撞一个 500。水印/种子这类参数对 OpenAI 无意义——表单按 `caps.watermark`/`caps.seed`
    直接不渲染，`assertParams` 只把**开启**水印当成错误（`false` 是没开，不是不支持）。
24. **协议是线格式，不是模型白名单（0.2.14 的真实教训）。** 0.2.14 把两套协议做成了互斥的模型集合，
    结果真机一用就炸：用户的「OpenAI 兼容」端点其实是自家网关的 `/v1`，服务的是 `doubao-seedream-5.5`，
    而表单里只有 GPT Image 1 / DALL·E 3 —— `model` 一栏发过去就是网关不认识的 id。0.2.15 改成：
    协议只决定**请求形状**，图片模型两套都能选；`GET /models` 拉到的列表反过来收敛 `available`，
    当前模型不在里面就跟着换（面板侧改 draft，保存时一次落盘）。三条实测：`watermark` 不是 OpenAI
    字段，但网关认，不传就给你盖「AI生成」角标，所以只对声明了该能力的模型透传；`response_format`
    只发给 `dall-e-*`；其余一律最小请求体（`model`/`prompt`/`size`/`n`）。实测：`https://test.kamente.com/v1`
    + `doubao-seedream-5.5`，文生图 17.8 秒、参考图 `/images/edits` 20.5 秒，都出图。
25. **拉过模型之后，下拉只列通道真的有的（0.2.16）。** 上一版的漏洞是「第一次拉取成功、但下拉还列着
    5 个模型、底下写着共 1 个」——用户照样能选一个网关不认的 id，然后收到和 0.2.14 同样的报错。
    现在 `source: 'gateway'` 时，设置页和工作台都用 `shelfOptions()` 把列表收窄到 `available`
    （换取的是：面板不再假装 `api.openai.com` 上能跑 Seedream）。表单里当前那个 id 始终保留，
    免得下拉变空白；`/api/caps` 顺带返回 `protocol`，让设置页知道这组 caps 是不是它正在编辑的那个
    协议——切协议但还没保存时不能拿旧协议的白名单去筛新协议的表。真机验证方式也补上了：
    `KAMENTE_HARNESS_LIVE=1 KAMENTE_HARNESS_BASE=… node test/panel-harness.mjs 47399`，
    面板直连真网关，种子数据自动跳过、不烧额度。
26. **人贴的是端点，不是 base（0.2.17）。** 让「真用户」演一遍：打开设置 → 切到 OpenAI → 把手里那串
    `https://test.kamente.com/v1/images/generations` 粘进网关地址 → 保存 → 出图。第一轮就崩：
    `trimBase` 只去掉尾斜杠，请求于是发到 `…/v1/images/generations/images/generations`，网关回
    400「请求参数错误」。修法两层：`trimBase` 认 `/images/generations`、`/images/edits`、
    `/images/variations`、`/chat/completions`、`/contents/generations/tasks`、`/models` 这些尾巴
    （大小写不敏感、顺带切掉 `?query#hash`），保存时就把地址规范成 base 落盘；`gateway.base()` 也走它，
    所以旧配置里已经存进去的脏地址不用重填。第二层是切协议/换地址/换 key 之后**自动拉一次模型**，
    当前模型不在 `available` 里就改成端点在服务的第一个——否则切到 OpenAI 默认填 `gpt-image-1`，
    而这类中转站只跑 Seedream，用户第一个人工动作（点生成）就撞同一个错。
27. **协议也是插件配置，不是服务私有状态（0.2.18）。** 用户反复报「设成 OpenAI Images 还是不行」，
    查下来请求链路是通的：同一份 key + `https://test.kamente.com/v1` 直连 200、插件在 `openai` 协议下
    也真出了图（1280×720，10 秒）。真正的问题是**这次设置没落进插件配置**：`~/.kamente/config.json`
    里没有 `protocol`、`baseURL` 还是 `/api/v3`，服务一直按 Kamente 网关说话。两个口子在 `index.js`：
    ① `configFromPlugin()` 的白名单里没有 `protocol`（`updateURL`/`updateCheck` 同样漏），而它既用来给
    服务喂初始配置、又用来把面板设置写回 `cordis.patch.yml`——于是 patch 里永远没有协议这一项，实际
    生效靠 `config.json` 兜底，一旦那份文件不在（换状态目录、被清、CLI 独立起服务）协议就无声退回
    `kamente`；② `Config` Schema 里也没有 `protocol`，插件页那侧任何 schema 驱动的读取/写入都碰不到它。
    现在两处都补上，`configFromPlugin` 对插件私有项（`updateURL`/`updateCheck`）改成「有才写」，避免
    面板保存时用 `undefined` 把插件页写过的值擦掉。回归测试见 `test/plugin.mjs`：保存一次 `openai`，
    断言 mock 的 `configEditor.edit` 收到了 `protocol` 与 `baseURL`。
28. **写回 `cordis.patch.yml` 是尽力而为，不是保存的前置条件（0.2.19）。** 27 修完之后仍保存不上，
    真正的拦路虎在 DSH 侧：`configEditor.edit()` 会走 `hmr.runExclusive()`，而 `runExclusive` 用
    `AsyncLocalStorage` 判嵌套——`install_bundle` 装包时那次 HMR 事务的 async 上下文会被**插件自己起的
    HTTP 服务继承**（`server.listen()` 就发生在事务里），于是此后每一个「保存设置」请求都被判成
    「在事务里再开事务」，直接 500 `HMR transactions cannot be nested`。这解释了更早的症状：10:34
    之后 `config.json` 再没被写成功过，20:15 装完 0.2.17 起用户怎么设都存不住，而面板链路本身是通的。
    插件改不了 DSH 的 HMR，所以把镜像改成**尽力而为**：`config.json` 落盘即算保存成功（服务立刻按新
    配置跑），`persist()` 失败只记在 `persistState` 里，随 `POST /api/config` 的 `patch` 字段返回；
    面板据此显示「已保存；插件配置要重开窗口后同步」，而不是假装成功或整条报错。重开窗口后服务在事务
    之外启动，下一次保存就会把 patch 补齐。测试见 `test/smoke.mjs` 的「a refused host mirror does not
    fail the save」。
29. **面板 CSS 的裸类名会被宿主的按钮复位吃掉（0.2.20）。** 预览框右上角的关闭键用裸 `.k-lb-x`
    写样式（`color: #e9ebee`），而 `theme.css` 里有一条 `.kc-root button{ font: inherit; color: inherit }`
    ——`(0,1,1)` 比 `.k-lb-x` 的 `(0,1,0)` 高一级，于是图标不拿设计色，改为继承 `--text`。深色主题下
    `--text` 恰好也是 `#e9ebee`，所以一直没显形；浅色主题下 `--text` 是 `#14171c`，在 `rgba(8,10,13,.55)`
    的深色半透明底上等于隐形（截图实测最亮像素 22/255，对比度约 1.2:1），看上去就只剩「一块比周围略深的
    黑方块」，自然像是「底色和底栏按钮不一样」。修法：选择器统一加 `.kc-root` 前缀并显式声明 `color`，
    底色压到 `rgba(6,8,11,.72)`、补一圈亮描边、去掉 `opacity`，保证白墙黑桌两种照片上都不低于 3:1。
    回归测试见 `test/plugin.mjs` 的「the preview close button outranks .kc-root button and stays legible」：
    它解析 `extra.css`，要求每个 `.k-lb-x` 选择器带 `.kc-root` 前缀、声明自己的颜色，并把底色分别叠到白底
    与黑底上算对比度（用旧的裸选择器跑会失败）。教训是通用的：面板样式表里凡是给「会被 `.kc-root button`
    命中的元素」上色，选择器至少要两个类名或带 `.kc-root`。
30. **作品卡片：一行放得下的才放，放不下的收进图标（0.2.20）。** 三处改动一起做，因为它们是同一个问题
    的三面：卡片整体偏高。① 缩略图：网格默认 4 列改 5 列（断点 1180/940/760/520 → 4/3/2/1），
    1300px 视口下卡片 306×260 → 242×195、缩略图 304×171 → 240×135；没有去改 `aspect-ratio: 16/9`，
    因为生成结果就是 16:9，压扁等于裁掉画面本身。② 底部留白：`用这张做视频` 曾经是一个带文字的按钮，
    自己占一整行（`.acts` 的 `margin-top: 6px` + 24px 按钮 + 9px 内边距）。现在四个操作全部改成图标
    （`title`/`aria-label` 保留文字），和 `今天 22:05` 挤进同一行：`.card .m` 变成 flex，`.card .m .acts`
    用 `margin-left: auto` 贴右，按钮高度收到 22px，`.body` 内边距 8/9/9 → 7/9/8，卡片底部省掉约 25px。
    ③ 顺带修掉一个哑 bug：收藏按钮挂的类名是 `k-starred`，而 theme.css 只认 `k-fav`（`.acts button.k-fav`），
    于是「已收藏」在卡片上从来没有颜色。改成 `k-fav` 后收藏态显示 `--warn`。
    图标新增 `redo`（重新生成），四态对应：重新生成 / 播放 / 用这张做视频 / 加入编排。回归测试见
    `test/plugin.mjs` 的「the work card keeps its actions on the timestamp line」：只钉两条结构事实
    （meta 行是 flex、操作组被 `margin-left: auto` 推右），不钉具体像素，免得改个内边距就误报。

31. **看图是「整框浮层」：交给宿主的 shell.overlay，别再自己造层级（0.2.22）。** 现象：看图时对话框浮着，
    但 DSH 顶部的「应用 / 编辑」和窗口右上角三个按钮还亮着、还点得到。根因有两层：① `position: fixed`
    只在没有任何祖先给它 transform / filter / contain / overflow 时才相对窗口定位，而面板被宿主放进聊天
    面板里，那层一旦带这类属性，`inset: 0` 就只盖住那块面板，`z-index` 也只在面板自己的层叠上下文里比较；
    ② 就算把 z-index 写到 2147483000，宿主的标题栏 / 浮动菜单还在另一套层叠上下文里。
    第一版（0.2.21）是 `react-dom.createPortal` 到 `<body>`：本地 harness 全绿（伪造工具栏 + transform 容器，
    `elementFromPoint` 落在遮罩上、宿主点击计数 0），真机上却毫无变化——而且当时**没有**任何东西能证明页面里
    跑的是哪个版本，所以「没生效」和「没修好」根本分辨不出来。0.2.22 装完立刻用 `cordis_inspect` 查了宿主的
    `shell.overlay`：`kamente-media-preview` 已经在占位列表里、active——浏览器半边是随安装热加载的，不用重开
    窗口；也就是说 0.2.21 那次失败是真实的（body portal 在 DSH 里确实压不过宿主工具栏），不是页面没加载。
    这条经验以后省事：判断「改了没生效」别靠直觉，先去查宿主里的 slot 占位。
    0.2.22 改用 DSH 给插件留的那一层：`ctx.slots.register({ name: 'shell.overlay', id: 'kamente-media-preview' })`。
    它的定位是「above every column and outside their scroll containers」，宿主自己的右键菜单和对话框都住在
    里面，于是「盖住工具栏」不再依赖我们猜 z-index 与层叠上下文。注意这一层本身是 click-through 的（入口要
    自己把 pointer events 开回来），所以 `.k-lb` 显式写了 `pointer-events: auto`——少了这一行就是「看得见、点不到」。
    预览的状态由 `panel/overlay.js` 的 `PreviewPortal` 发布、`PreviewLayer` 消费：作品 / 收藏 / 工作台三处只保留
    自己的 `viewing` 状态，对话框不再画在面板的 DOM 里。`Modal`（剪辑选择器、更新弹窗）仍走 `runtime.js` 的
    `layer()`（body portal）——它们是面板内部的小流程，先不动。
    同时补了 **面板构建号**：`scripts/build-client.mjs` 把 package.json 的版本编进虚拟模块 `panel/build.js`，
    设置页底部显示「面板构建 v0.2.22」。服务端 `/health` 读的是磁盘上的 package.json，装完立刻就是新版本，而
    窗口里跑的却可能还是旧的 client.js——两者会互相矛盾，只有这一行说明页面自己构建自哪个版本。
    回归测试见 `test/plugin.mjs` 的「the enlarged view is hosted by the frame-wide overlay」；harness 的
    `?chrome=1` 伪造宿主工具栏 + transform 容器，面板挂在 `#root`、浮层挂在 `#overlay`（两个 React root，
    正好复现「面板在容器内、浮层在框级」的关系）。

32. **删除只有一条路：多选 + 确认，一次批量（0.2.23）。** 原来每张卡的 ⋯ 菜单里有两条几乎一样的东西——
    「移出作品库」（只摘记录、文件留在磁盘）和「删除文件」（文件删了、记录标为缺失）。两条都不是用户心
    里的「删掉」，而且单张删、单张点、单张确认，清一批图要点十几次。现在：卡片上不再有任何删除入口，作
    品页右上角一个「选择」进入多选（整张卡就是复选框，缩略图右上角一个方框，未选空心、选中点亮），选完
    按「彻底删除 N」，弹窗写明「连同磁盘上的文件，不经过回收站，删除后无法恢复」，确认后一次请求把文件
    和记录一起删掉，列表上方回一句「已彻底删除 N 个作品，释放 X」。Esc 退出选择；确认框开着时 Esc 只关
    确认框——它用捕获阶段 + stopPropagation，作品页那个冒泡监听收不到那次按键（和预览同一套理由）。
    服务端新增 POST /api/works/delete（{ ids, mode }，默认 both，一次最多 200 个，返回
    { removed, unknown, bytes }）：整批只写一次 works.json，bytes 是真正从磁盘删掉的字节数，面板用它
    显示释放量。store.removeMany 与 store.remove 语义一致；单条 DELETE 保持原样（文档与冒烟测试仍在
    用它）。确认框没有另起一套：overlay.js 的 confirmAction 把标题 / 正文 / 按钮做成数据，由 PreviewLayer
    在同一个整框浮层里渲染——上一轮刚证明面板自己的层压不过宿主，一个「删不删」的问句如果被宿主工具栏
    盖住、点不到，比不弹更糟。panel/ui.js 顺手把弹窗外框拆成 Sheet（焦点陷阱、Esc、焦点归位都在里面），
    Modal 变成 layer(Sheet)，于是确认框和面板内的导入 / 更新弹窗共用一个框。
    回归测试：test/smoke.mjs 的批量删除两条（文件与记录一起没、unknown 与空 ids 的边界）、
    test/plugin.mjs 的「deletion is one batch action with a confirmation, not a card menu」。

33. **设置页按「对象」排版，版本号挪到页头（0.2.24）。** 原来的设置页是「通道 / 用哪个模型 / 默认参数 /
    输出」四张卡，按**表单字段类型**分：想知道「图片默认几比几」得先跳到「默认参数」，再回头去「用哪个
    模型」确认是哪个模型在说话；页脚还挂着一行「面板构建 v0.2.22」，把开发用的版本标记摆到了用户面前。
    现在按**用户心里的对象**分：一个通道（协议、地址、Key、测试、拉取模型）、图片（模型 + 默认分辨率 +
    默认数量 + 水印）、视频（同上）、输出（目录 + ffmpeg）。每张卡有图标、标题和一句说明；字段按 11px
    节奏排，卡片之间 12px。分辨率做成「按比例画的小方块 + 真实像素」的按钮——选 16:9 还是 9:16 不必读
    数字；方块由 aspect-ratio 生成，不加载任何图片资源。
    版本号从页脚搬到页头右上角：左「设置」+ 一句副标题，右一枚安静的胶囊 v0.2.24。它取服务端 /api/config
    报的 version；面板自己构建自哪个版本只留在胶囊的 title 里——平时看不见，但「装上了却还是旧 bundle」
    时仍然查得到（0.2.22 那次就是靠这一行才分清「没生效」和「没修好」）。
    「默认分辨率」是这次新增的配置：defaultImageSize / defaultVideoSize 存成 WxH 字符串，normalizeConfig
    按当前模型的能力表夹一次——模型没有这个尺寸就回落到模型自己的默认，不让一份存进去的配置等到生成时才
    报错；openai 协议没有视频模型，defaultVideoSize 直接空着。工作台打开时用它起步；用户在设置里改了默认
    值，工作台里那张还没提交的表单也跟着换（只在默认值本身变化时触发，不抢用户自己挑的尺寸）。
    顺带把保存按钮改成不再「没改动就灰着」：灰按钮既不说为什么，也把「我到底改没改」藏起来，现在点一下
    给一句「没有改动」。页脚是一条贴底、半透明 + 模糊的保存条；0.2.44 把左下角那条「有改动未保存」
    也删了，只留右下角的保存按钮。
    回归测试：test/plugin.mjs 的「settings page shows the version in its header, not a build line」、
    test/smoke.mjs 的「default sizes are clamped to what the model supports」。
    接口与工具也跟着走：POST /api/generate 不传 width/height（只传一个也算没传）时按 defaultImageSize /
    defaultVideoSize 补，kamente_image / kamente_video 的 required 从 [prompt, width, height] 收成 [prompt]。
    补出来的尺寸还要按请求点名的那个模型再夹一次（工具可以点名配置之外的模型），所以「用默认值」不会变成一个
    该模型不认的请求；这三个行为由 test/smoke.mjs 的「a request without width/height uses the configured
    default size」和 test/plugin.mjs 的 required 断言钉住。


34. **设置页换成「一行一项」的参数表（0.2.37）。** 33 那版的四张卡各带图标、标题和一句说明，字段
    还按「标签一行、控件一行」竖着排：八行标签、整页 929px，一屏放不下还得滚；真正被投诉的是**说明句
    到处独立占行**——卡片头一句、字段下一句、页脚再一句，眼睛在一堆灰字里找不到「哪个是要改的东西」。
    现在的结构是一张表：一行 = 一个设置项，`[标签 104px] [控件 556px] [右轨道 156px]`，行高 36、控件
    30；节与节之间只有一条发丝线，不再套卡片。说明一律**跟标题同一行**（`通道 / 默认模型 设置默认使用
    模型 / 输出 设置素材保存目录`），超出就省略号 + title；七个标签和三个标题都从同一条左边缘起——
    为此把节头那个 13px 图标去掉了（它是唯一把标题往右推 20px、和标签列错开的东西）。
    动作收敛到右轨道那一列：状态点、测试连接、清除、打开、安装都在同一个右边缘上，扫一眼就知道
    「这一行现在什么状态、能点什么」。整页从 929px 收到 496px，一屏放得下全部七项。
    三处交互是这一版新加的，都为了「不要让用户猜」：
    - **API Key 默认显示掩码**（`sk-demo*******abcd`：真实 key 的头尾各 4 位，中间的星是固定 7 个），
      右内侧一枚眼睛；点开才向 `GET /api/config/key` 要明文（要 `x-kamente-token`），再点只清回掩码，
      不缓存。[`ConfigStore.keyState()`](lib/config.js) 因此多返回一个 `hint`，面板画掩码不必先拿明文。
    - **ffmpeg 一键安装**：找不到时轨道里是「安装」，点下去在服务端后台跑。Windows 下是
      gyan.dev essentials 静态包、用 `zlib.inflateRawSync` 自己解 zip、定位 `bin/ffmpeg.exe`；
      macOS 先 `brew install ffmpeg`，没有 Homebrew 或 brew 失败就退回 ffmpeg-static 的 darwin
      单文件构建（arm64/x64 按 `process.arch`，0.2.42）。写完 `config.ffmpegPath` 之后要清掉
      队列里缓存的探测结果——否则「装好了但第一张卡还说找不到 ffmpeg」得重开窗口才好。
      面板轮询 `GET /api/ffmpeg` 的 `install.phase/received/total` 把按钮画成「安装中 42%」；
      进度状态是**数据驱动**的（不是本地开关），所以下载期间刷新页面还能接着看。装完按钮变「重新检测」。
    - **「重新检测」每次都真探测，自动检测取版本最高的那个**（0.2.42）：PATH 里先出现的未必是
      新的，而「刚装完新版，点一下看版本号」正是这个按钮的用途（`detectFfmpeg` 探测全部候选、
      按 `candidates` 返回；手填路径仍是承诺，能跑就用、不参与版本比较）。回归测试：
      test/ffmpeg.mjs（候选顺序 / 版本比较 / 平台拒绝不落文件）。
    - **那一行只说现状**（0.2.43）：输入框回到满宽，**占位符**就是检测到的路径；没装写
      「未检测到ffmpeg」。旁边那句「● 已找到 ffmpeg 9.0.2」和红点都删了 —— 状态改由右侧两个
      动作表达：「安装」（没装）/「更新 + 重新检测」（装了）。版本号也能看见：输入框的 `title`。
    - **「更新」的灰/亮是问出来的**（0.2.43）：`lib/ffmpeg-latest.js` 抓
      `https://ffmpeg.org/download.html`（30KB，取所有 `ffmpeg-x.y.z.tar.*` 里最大的那个 ——
      页面同时列着 8.0.4 / 7.1.6 这些老分支，**不能只取第一条**），6 小时缓存；第一次 `GET
      /api/ffmpeg` 只回 `update.pending: true`，面板补一拍再问，绝不为一个按钮的字色等网络。
      断网时 `update.error` 带一句人话、按钮灰着、设置页照常。点「更新」= `POST
      /api/ffmpeg/install {upgrade:true}`：Windows 强制重下并清掉旧构建目录（不清的话 `findExe`
      可能又把旧的那份交回来），macOS 走 `brew upgrade` 且**不**退回 6.1.1 静态构建（那是降级，
      没有 Homebrew 就直接说清楚）。
    - **输出目录显示完全路径**：`/api/config` 多返回 resolve 过的 `outputDir`，字段用它起步；这一行是
      唯一的「满宽行」(`.kset-row.wide`，控件 728)，完整路径才有地方展开，「打开」跟到输入框尾巴上。
    模型下拉宽度按用户两次反馈定在 **364px**（满宽 556 → 728 太宽 → 一半 364）：名字放得下，右边不留
    一大片空白。窗口窄于 620px 时整行改成「标签上移一行、控件与动作并排」。
    协议那一行从两张带说明的单选卡压成一对胶囊（36px 的行放不下卡片），**行为不变**（换协议模型自动
    匹配、地址跟着默认值走、OpenAI 下没有视频模型），两句解释挪到这一组的 `title` 上。
    回归测试：test/plugin.mjs 的「the settings form is a capped table with one setting per row」、
    「protocol picker stays a 原厂/OPENAI pair with model auto-matching」。
    效果图与定稿记录：docs/ui/settings-v6.html、docs/UI-SPEC-v6-settings.md。


## 4. 与需求文档的偏差（需要确认）

`DEV-SPEC.md` 与 `UI-SPEC-v5.md` 是最初的需求稿，其中「一份 SPA + DSH 里 iframe」的形态**已被取代**；
凡文档提到 SPA/iframe/`web/` 的地方以本表为准。

| 项 | 文档 | 实现 | 理由 |
|---|---|---|---|
| 服务生命周期 | detached，关宿主任务继续 | 插件进程内；`kamente serve` 可独立跑（headless） | 宿主没有可靠的 node 可执行文件，detached 会造出第二个队列（你已确认保持现状） |
| 面板形态 | 一份 SPA，DSH 里 iframe | React 组件直接挂 `conversation.view`，打包进单个 `client.js`；`web/` 已删除 | iframe 与「插件不可动态取模块」两条限制都会让它失效；一份代码两种挂载反而漂移 |
| 配乐 | 无 / 轻音乐 / 本机文件 | 只有「无」（纯文本，不画控件） | 没有内置音频文件，也没有上传端点；画一个点了没反应的控件更糟 |
| 编排裁剪 | 接口有 `in`/`out`，UI 未要求 | **0.2.3 已暴露**（起点/终点，含校验） | 服务端早已支持，只是没接 UI |
| MCP 出口 | M0/M11 要求 | 已移除（`lib/mcp.js`、`bin/kamente-mcp.js`、MCP 测试） | 按你的决定：纯插件方式 |
| 自动更新 | 未要求 | 只做检查/下载/校验，安装仍由 `plugin_manager` 完成 | DSH 不向插件暴露 bundle 管理，自装会绕过 profile 登记 |
| 删除 | 卡片 ⋯ 菜单（移出作品库 / 删除文件） | 多选 + 确认后彻底删除（0.2.23） | 两条菜单语义都不是「删掉」，而且逐张确认清不动一批图 |
| 设置页布局 | §7 两列四卡，按字段类型分 | 按对象分四卡（通道 / 图片 / 视频 / 输出），版本号在页头右上角 | 想调「图片默认分辨率」时不必跨卡找模型；版本号属于页头，不属于页脚 |

## 5. 怎么跑

```powershell
node bin/kamente.js serve            # 只起本地服务（http://127.0.0.1:47321/ 是探测 JSON，不是页面）
node bin/kamente.js probe            # 实例、健康、ffmpeg

# 面板：装进 DSH 后，会话视图右侧多一个「Kmedia」
# 状态目录：%USERPROFILE%\.kamente（KAMENTE_HOME 可覆盖）
```

## 6. 测试

```powershell
node scripts/build-client.mjs           # 改了 panel/ 后必须重跑（否则 test 会失败）
node scripts/build-client.mjs --check   # 只校验产物是否最新
node test/plugin.mjs        # 16 项：插件装配（单路由、8 个工具、代理、更新端点、URL 重写、client.js 自包含、浮层层级）
node test/update.mjs        # 11 项：版本比较、清单校验、6 小时缓存、sha256 拒绝、离线降级
node test/smoke.mjs         # 23 项：校验、生成、队列、作品、鉴权、Range、收藏、灵感、探测、裁剪校验、从对话导入、OpenAI 协议（文生图 / edits / 无视频）
node test/film.mjs          # 4 项：真 ffmpeg 合成（含片段裁剪后 ~3.5 秒）

# 浏览器 harness（看界面、验交互，不需要装插件）
node test/panel-harness.mjs 47331   # React 面板 → http://127.0.0.1:47331/?tab=bench&mode=vid
                                    # 末尾加 &chrome=1：伪造宿主工具栏，验证浮层盖住宿主且点不到
node test/client-harness.mjs 47341  # 真实 client.js：?view=panel 画布 / ?view=card 工具卡
```

`panel-harness` 用 vendored React（`test/vendor/`，只用于测试）直接渲染 `panel/` 源码；
`client-harness` 用假的 `window.__ModuleLoader__` 加载**真实 `client.js`**，把槽注册、打包后的模块表、
样式注入、工具卡都跑一遍——它跑得通，说明装进 DSH 后不会因为「模块取不回来」而白屏。
两个 harness 的静态托管来自 `test/serve-static.mjs`（产品代码里已经没有静态服务）。

## 7. 打包与安装

```powershell
node scripts/build-client.mjs --check
npm pack                       # kamente-dsh-media-dev-0.2.8.tgz
node scripts/release.mjs --notes "一句话说明"   # 备齐 update.json + tgz（上传到网关静态目录）
```

安装走 DSH 的插件管理（`plugin_manager` `install_bundle` / **插件 → 添加插件**，选那个 `.tgz` 或本目录），
不要手工 `pnpm add`：手写 profile 的 `package.json` 不会登记到 `dsh.profile.bundles`，
插件根本不会加载。装完刷新页面（或 `set_plugin` 重新组合一次），新会话里看「Kmedia」。

后续版本的更新走 `docs/UPDATE.md` 那套：网关静态目录放清单与 tgz，面板顶栏出现「新版本 x.y.z」，
点开是更新弹窗（设置页不放这张卡）；下载校验后把 `install_bundle` 指令交回助手。装完**重开窗口**——
Host 半侧代码已在进程里，刷新换不掉。

## 8. 0.2.44：一次安全审计的收尾

这一版没有新功能，只有「把上一次审计列出来的口子都堵上」，外加两处体验清理。

Host 与凭据：

- `isLocalHost` 改成解析 `Host` 再比对回环名（`127.0.0.1` / `localhost` / `::1`）。原来用
  `startsWith('127.0.0.1:')`，`127.0.0.1:80@evil.example` 这种带 userinfo 的串能混过去；缺
  `Host` 头原来算「本机」，也一并改掉。
- `GET /api/config` 的 `key.hint`（真实 key 头尾各 4 位）只在请求带 `x-kamente-token` 时给。
  面板经宿主代理，代理每次都会补这个头；直接 `curl` 那个端口只看到 `hint: ''`。
- `POST /api/test` 只接受 `https:`（本机回环的 `http:` 例外，本机中转站常用），并且「用已保存的
  key 测」必须显式传 `useSaved: true`。原来省略 `apiKey` 就会把已存的 key 发到任意 `baseURL`，
  是一条现成的外泄路径。设置页已经跟着补了这个字段。
- 工具结果不再带签名 URL：`store.decorate()` 会往 `files[].url` 里塞 `?t=<写令牌>`（面板的
  `<img>` 加不了请求头，只能这样），而工具结果会进模型上下文与日志。`lib/tools.js` 现在把
  `url` / `downloadUrl` / `openUrl` 剥掉再返回，只留 `rel` 和 `workId`。
- `openUrl` 整个删掉：本地端口只提供 API，那个 `/?tab=work` 打开只是一页探测 JSON。看作品去面板。
  工具卡不再渲染那个链接，`/` 仍返回探测文档（它本来就写着「界面在 DSH 里」）。
- 背景音乐只收本地路径：`http:` / `concat:` / `pipe:` 这类 ffmpeg「协议」前缀会被拒。ffmpeg 把
  `-i` 的参数当协议解析，放进去就能让它出网或读设备。

下载与自更新：

- `lib/update.js`：清单里的 `tarball.url` 解析后必须是 https（本机回环除外），否则算 `bad-manifest`；
  `stagedForInstall()` 每次重新算 sha256/大小，对不上就删掉暂存文件，而不是把一个被改过的包交给
  Host 安装器。
- `lib/ffmpeg-install.js`：下载地址与重定向后的最终地址都要在 https 白名单里（gyan.dev /
  github.com / objects.githubusercontent.com / github-releases.githubusercontent.com /
  evermeet.cx）。ffmpeg 的 zip 没有发布方可信的摘要，所以这一层是「只能从这些站点取」，不是内容校验。

打包与测试：

- `scripts/check-secrets.mjs`：用 `npm pack --dry-run --json` 拿到真正会进包的文件，逐个扫
  本机 `~/.kamente` 里的凭据内容、`sk-…` / `AIza…` / `Bearer …` / `x-api-key: …` / 私钥头。
  命中就退出 1，`release.mjs` 与 `npm test` 都会先跑它；`dist/update.json` 的说明也过同一套扫描。
- `npm test` 以前只能在作者机器上跑：`index.js` 依赖的 `@deepseek-ai/dsh-tools` /
  `@deepseek-ai/schemastery` 只是手动塞进 `node_modules` 的桩。现在两个包进了 `devDependencies`
  （`0.0.1-rc.1` / `3.19.0`）并附 `package-lock.json`，CI 里 `npm ci && npm test` 能跑；
  干净副本（无 `node_modules`）实测通过。`test/plugin.mjs` 里读 schema 的几处断言随之改成读
  `parameters.properties.*` 与根 `required`（真实编译产物与旧桩的形状不同）。
- `package.json` 补 `engines`：`node` 与 `dsh >= 0.2.3-alpha.2`（这是唯一实测过的宿主版本，
  低版本没验证过，宁可让插件管理器在安装时拒绝，也不要运行到一半崩）。
