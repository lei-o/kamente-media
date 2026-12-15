# Kmedia · Kamente Media for DeepSeek Harness

在 DeepSeek Harness 里直接生成 **Seedream 图片**、**Seedance 视频**，再把片段用 ffmpeg 剪成一部片子。
面板是一个完整的本地工作台：提示词、参考图、首尾帧、批量、收藏、作品库、字幕与配乐，全部在一处。

![Kmedia](docs/preview.svg)

## 界面

右侧顶部横排承载「工作台 / 作品 / 灵感 / 收藏 / 设置」，不占作品和预览的横向空间；工作台把结果与提示词放在主列、生成参数放在右列，
编排在片段列表内直接裁剪和写字幕。作品卡可以直接重新生成：先看原提示词，可改可不改；视频时长与输出尺寸按模型当前官方参数设置。深色与浅色主题都会跟随 DSH。详见 [docs/UI-v6.md](docs/UI-v6.md)。

## 装什么、怎么装

插件包名 `@kamente/dsh-media-dev`，仓库根目录就是包本身，所以 git 地址可以直接当安装源。

### 1. 图形界面（推荐）

**侧边栏 → 插件 → 添加插件**，粘贴：

```
github:lei-o/kamente-media
```

### 2. 让助手装

```
plugin_manager install_bundle target=github:lei-o/kamente-media
```

### 3. 钉死到某个提交（可被 DSH 原生「更新」）

把分支换成 40 位 commit，插件页才会把它标成可更新的 git 包：

```
plugin_manager install_bundle target=github:lei-o/kamente-media#<40位提交>
```

### 4. npm

```
plugin_manager install_bundle target=@kamente/dsh-media-dev
```

装完**重开 DSH 窗口**：Host 半侧的代码在进程里，刷新面板换不掉。

> 仓库里带着已经构建好的 `client.js`，所以从 git 安装不需要在本机跑构建，也不需要联网拉 devDependencies。

## 更新

### 在面板里点

打开 Kmedia 面板的「设置」，标题右侧会显示当前版本胶囊；有新版时同时显示 `有新版本` / `更新已就绪`：

1. 点胶囊 → 打开更新弹窗，看更新说明
2. **下载并校验** → 包落到本机，校验 size 与 sha256
3. **一键升级** → 走 DSH 的 `pluginManager` 服务安装，装完重开窗口

> 一键升级调用的是 DSH Host 的插件管理服务，失败会显示原因；按钮旁边仍然保留「复制指令」，方便交给助手或自己执行。

### 用助手

```
kamente_update action=download     # 只下载并校验，返回 installCommand
plugin_manager install_bundle target=file:<file>
```

### 更新清单从哪来

默认读 `https://lei-o.github.io/kamente-media/update.json`。清单是纯静态 JSON，
服务端就是 GitHub Pages 上的一个目录，没有接口、没有鉴权：

```
update.json
releases/kamente-dsh-media-dev-0.2.38.tgz
```

想换成自己的服务器，把同样两个文件放到任意静态目录，再把插件设置里的 **updateURL**
指到 `.../update.json` 即可。清单格式见 [docs/UPDATE.md](docs/UPDATE.md)。

## 配置

插件设置页（**插件 → Kmedia**）里配：网关地址、API Key、默认模型、分辨率、输出目录、ffmpeg 路径、
并发数、更新地址。面板里的「设置」页写的是同一份配置，两边不会打架。

ffmpeg 只需要装一次：设置里留空就自动探测（PATH + 各平台常见安装位置），那一行的输入框会写出
检测到的路径（没有就是「未检测到ffmpeg」）。没装时按钮是「安装」——Windows 下载静态构建，macOS
走 `brew install ffmpeg`（没有 Homebrew 就下 darwin 单文件构建）；Linux 没有一键安装，用系统包
管理器装好、把路径填进来即可。装了之后按钮变成「更新 / 重新检测」：**有新版「更新」才能点，
没有就是灰的**；换版本后点「重新检测」，它会重新探测并显示版本号。

| 项 | 默认 | 说明 |
|---|---|---|
| `protocol` | `kamente` | `kamente` = Seedream/Seedance 中转；`openai` = OpenAI Images |
| `baseURL` | `https://www.kamente.com/api/v3` | 网关基址，不要带 `/images/...` |
| `imageModel` | `doubao-seedream-5.5` | 默认图片模型 |
| `videoModel` | `doubao-seedance-2.5` | 默认视频模型 |
| `outputDir` | `kamente-output` | 产物目录，相对状态目录或绝对路径 |
| `maxConcurrent` | `4` | 同时跑几个任务（1–8） |
| `updateURL` | GitHub Pages 清单 | 更新清单主地址 |
| `updateMirrorURL` | 空（回退到 `baseURL` 同源） | 清单镜像，国内更快；主地址失败时自动尝试 |

## 开发

```bash
node scripts/build-client.mjs          # 由 client.src.js + panel/* 生成 client.js
node scripts/build-client.mjs --check  # 发布前：确认 client.js 没和源码脱节
node scripts/release.mjs --notes "一句话"  # 本地产出 update.json + tgz
```

目录：

| 路径 | 作用 |
|---|---|
| `index.js` | Host 半侧：起本地服务、注册工具、代理面板请求、更新端点 |
| `client.js` | **生成物**，浏览器半侧的唯一入口，不要手改 |
| `client.src.js` + `panel/` | 面板源码（React，ESM） |
| `lib/` | 服务端：网关、队列、作品库、ffmpeg、更新器 |
| `bin/kamente.js` | 独立运行（`serve` / `probe`），不依赖 DSH |
| `scripts/` | 构建、打包、发布、替换仓库占位 |
| `docs/` | 接口、开发笔记、更新协议 |

发版流程见 [docs/UPDATING.md](docs/UPDATING.md)。

## 授权

MIT。网关与模型由使用者自己提供，本仓库不含任何密钥。
