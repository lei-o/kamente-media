![Kamente media connects the agent to the Kamente gateway](preview.svg)

# Kamente media · Kmedia

One workspace for the Kamente gateway — Seedream images, Seedance videos and
ffmpeg films — usable as tools in the chat and as a panel beside it.

## What you get

- **Kmedia panel** (`conversation.view`): a right-aligned top navigation row for 工作台 / 作品 / 灵感 / 收藏 / 设置
  above a full-width, result-first canvas. The workbench has three modes — 图片, 视频, 编排. Results and the prompt
  composer share the main column; the model and official size/duration/count controls sit in one
  right-hand rail. 编排 shows its clip list under the result and trims each clip by start/end seconds
  before composing. Dark and light themes follow the host.
- **Chat cards** (`tool.call.toolview`): a finished `kamente_image`,
  `kamente_video` or `kamente_render` call shows a thumbnail, the real pixels and
  a way into the canvas instead of raw JSON.
- **Tools** the agent can call, with results that come back as local files plus an
  `openUrl`.
- **Local service** at `http://127.0.0.1:47321` (started by the plugin, or
  `kamente serve` for a headless one) that owns the queue, `works.json` and the
  files. It speaks REST only; the interface is the panel.


## Tools

| Tool | What it does |
|---|---|
| `kamente_image` | Seedream image (1–6 per call) with `width`/`height`, `format`, `seed`, `watermark` and up to 4 reference images |
| `kamente_video` | Seedance text-to-video or first/last-frame video; polls until the mp4 is on disk |
| `kamente_render` | Compose 1–10 video works into one film with fade, per-clip subtitles and music (a single clip means editing that clip) |
| `kamente_works` | List/search/fetch works; `latest` returns the one you just edited |
| `kamente_task` | `get` / `list` / `cancel` a task with its progress and phase |
| `kamente_save` | Download a work's file or any result URL to a path |
| `kamente_config` | Read or change the gateway URL, key, models, output directory, ffmpeg and concurrency |
| `kamente_update` | Check the published manifest, or download and verify a newer build; installing stays a `plugin_manager` call |

Parameters are validated against one capability table before any request leaves
the machine, so an unsupported size, duration, count, format or frame is refused
locally with a readable message.

## Configuration

The gateway must implement the Ark-compatible surface the relay exposes:

- `POST <base>/images/generations` for Seedream
- `POST|GET|DELETE <base>/contents/generations/tasks` for Seedance

Settings live on this bundle's page under **Plugins**, and the same values power
the panel's 设置 tab:

- **Gateway base URL** — for example `https://www.kamente.com/api/v3`
- **API key** — stored in the Harness credential store under the configured key name, never in the patch file
- **Image model / Video model** — chosen from the supported list, not typed
- **Output directory** — absolute, or relative to the state directory
- **ffmpeg** — empty means auto-detect; 编排 needs it
- **Concurrency** — 1–8 task slots shared by images, videos and films

State lives in `%USERPROFILE%\.kamente` (override with `KAMENTE_HOME`): the
configuration, the key for standalone runs, the instance file and the output
directory.

## Limits

- `kamente_video` polls in-process; long jobs use a larger timeout or call `kamente_task` afterwards.
- Result links usually expire; every generated file is already downloaded to the output directory.
- Image-to-video generally needs `ratio: adaptive`; a fixed ratio can be rejected by the gateway as a task-type constraint.
- Produced files are never deleted on a timer — only when you ask (作品 card `⋯` → 删除文件).
- A 编排 clip can be trimmed by start/end seconds; the end must be after the start and inside the clip, and both the panel and the service refuse anything else.
- A local reference image picked from disk is inlined as a data URL and capped at 10 MB, because it travels inside a JSON request body.
- 配乐 is not available yet: the sound row offers 原声 only, with no bundled audio and no upload endpoint.
