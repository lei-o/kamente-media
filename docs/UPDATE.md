# 更新服务端 · 静态目录就够了

更新功能只有两个动作：**读清单**、**下包**。两件事都是 `GET`，没有鉴权、没有数据库、
没有接口逻辑——所以服务端不是"一个服务"，而是**一个目录**。

```
https://<你的域名>/media/update/
├── update.json                                  # 清单，no-cache
└── releases/
    ├── kamente-dsh-media-dev-0.2.4.tgz          # 旧版本留着，回滚只改指针
    └── kamente-dsh-media-dev-0.2.5.tgz
```

插件默认按 `baseURL` 的同源推导清单地址（`https://www.kamente.com/api/v3` →
`https://www.kamente.com/media/update/update.json`），也可以用配置项 `updateURL` 指到别处。

## 1.5 双通道与回退（国内网络）

公开通道是 GitHub Pages，国内可用但不算快；产品自己的域名快得多。所以更新器按顺序试
**两个**地址，第一个成功就停：

| 顺序 | 地址 | 配置项 |
|---|---|---|
| 1 | GitHub Pages 清单 | `updateURL` |
| 2 | 自己的镜像 | `updateMirrorURL`（留空则用 `baseURL` 同源的 `/media/update/update.json`） |

实测（2026-12，本机到公网）：`github.com` 6/6、84ms，`api.github.com` 6/6、127ms，
`github.io`（Pages）5/5、294ms，`www.kamente.com` 5/5、106ms，而
**`raw.githubusercontent.com` 只有 3/6**——所以清单**不要**放 raw，Pages 或自有域名都行。

一次检查只是一个小 JSON，回退的代价是一个请求，且只在上一个地址失败时才发生。面板的
更新弹窗会显示「清单来源」，直接告诉你这次是哪条通道答的；全部失败时列出「已尝试」的
主机。

## 1. 清单格式

```json
{
  "schema": 1,
  "name": "@kamente/dsh-media-dev",
  "latest": "0.2.5",
  "publishedAt": "2026-12-03T10:00:00Z",
  "notes": {
    "zh": ["编排支持逐段裁剪", "本机参考图上限 10 MB"],
    "en": ["per-clip trim", "10 MB local reference cap"]
  },
  "tarball": {
    "url": "releases/kamente-dsh-media-dev-0.2.5.tgz",
    "sha256": "9f2c…",
    "size": 187804
  }
}
```

| 字段 | 约定 | 为什么 |
|---|---|---|
| `schema` | 固定 `1`（插件不认别的版本） | 清单以后能加字段而不弄坏老客户端 |
| `name` | 必须是 `@kamente/dsh-media-dev` | 防止指错包 |
| `latest` | 必须存在对应的 tgz | 回滚 = 把这里改回旧版本号 |
| `notes.zh` | 3–5 条，一句话一条 | 面板原样展示，别塞 CHANGELOG 全文 |
| `tarball.url` | 相对路径最省事（换域名不用重发清单） | 插件按清单 URL 解析成绝对地址 |
| `tarball.sha256` | **由发布脚本算，禁止手写** | 手抄哈希是这类机制最常见的错 |
| `tarball.size` | 同上 | 提前挡住半截下载 |

插件侧的硬限制：包体积上限 64 MB；`sha256` 必须是 64 位小写 hex；缺字段一律当
`bad-manifest` 处理（面板提示"清单有问题"，不会去下载）。

## 2. 托管方式

nginx：

```nginx
location = /media/update/update.json {
    add_header Cache-Control "no-cache";
    root /srv/media;
}
location /media/update/releases/ {
    add_header Cache-Control "public, max-age=31536000, immutable";
    root /srv/media;
}
```

Express（网关已经是 Node 的话）：

```js
app.use('/media/update', express.static('/srv/media/update', {
  setHeaders: (res, file) => {
    res.setHeader('Cache-Control', file.endsWith('.json')
      ? 'no-cache'
      : 'public, max-age=31536000, immutable')
  },
}))
```

清单必须 `no-cache`（发布后立刻可见），tgz 必须长缓存（版本号在文件名里，内容永不改）。

## 3. 发布一次

```bash
node scripts/release.mjs --notes "编排支持逐段裁剪" --notes "本机参考图上限 10 MB"
# 产物在 dist/：update.json + releases/*.tgz
```

脚本做四件事，顺序固定：

1. 读 `package.json` 的 `version`（唯一版本真源）；
2. `pnpm pack`（或直接用传入的 tgz）；
3. 算 `sha256` 与 `size`；
4. 写 `dist/update.json`，打印要上传的文件清单。

上传到服务器的 `media/update/` 即可。旧 tgz **不要删**：回滚只需要把 `latest`
改回上一个版本号，插件那边就当作一次正常更新。

## 4. 安全边界

- 包只被**下载和校验**，插件从不执行清单里的任何东西；安装永远是用户或助手显式调用
  `plugin_manager`。
- 清单与包同源：能改你的清单的人，本来也能改你的网关响应。若要防中间人篡改，可在
  `update.json` 上加 Ed25519 签名并把公钥内置进插件——默认不做，多一层密钥管理，
  对内网/自有域名收益有限。
- `latest` 只能往上或回滚，别指向一个从没发布过的版本；插件不会去猜。

## 5. 三方分工

| 谁 | 做什么 |
|---|---|
| 静态目录 | 发清单、发 tgz |
| 插件 Host 半侧 | 查清单（6 小时缓存）、下载、校验 sha256、落到 `$KAMENTE_HOME/updates/` |
| 面板 | 标题栏胶囊（有新版/已就绪时才出现）、更新弹窗、显示安装指令 |
| 助手 | `plugin_manager install_bundle target=file:<file>` 真正安装 |

最后一步不能自动化：DSH 没有把 bundle 管理暴露给插件，插件也改不了自己的
`dsh.profile.bundles` 条目。这是产品约束，不是偷懒。
