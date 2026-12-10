# 发版与更新通道

一条命令发版：**改版本 → 打标签 → 推标签**，剩下的由 GitHub Actions 做完。

```bash
# 1. 改版本（唯一版本真源）
npm version patch --no-git-tag-version     # 0.2.38 → 0.2.39

# 2. 重新构建面板并确认没有脱节
node scripts/build-client.mjs
node scripts/build-client.mjs --check

# 3. 提交
git add -A
git commit -m "feat: ..."

# 4. 打标签推上去（标签名 = v + package.json 的 version）
git tag -a v0.2.39 -m "编排支持逐段裁剪" -m "本机参考图上限 10 MB"
git push origin main --follow-tags
```

标签推送后 `.github/workflows/release.yml` 做五件事：

1. 校验标签与 `package.json` 的 `version` 一致，不一致就失败；
2. 跑 `build-client.mjs --check`，`client.js` 与源码不同步就失败；
3. `npm pack` + 算 `sha256`/`size` + 写 `dist/update.json`（**哈希由脚本算，不许手写**）；
4. 把 tgz 挂到 **GitHub Release**；
5. 把 `update.json` 和 `releases/*.tgz` 推到 **gh-pages** 分支。

## 一次性的仓库设置

1. **Settings → Pages**：Source 选 *Deploy from a branch*，Branch 选 `gh-pages` / `/ (root)`。
   第一次发版前 gh-pages 还不存在，可以先手动建一个空分支，或者发完第一次再回来选。
2. **Settings → Actions → General**：确认 workflow 有写权限（`permissions: contents: write` 已经在 workflow 里声明）。
3. 仓库必须是 **public**：更新器不做任何鉴权，私有仓库的清单和包客户端读不到。

## 客户端会看到什么

```
https://lei-o.github.io/kamente-media/update.json
```

```json
{
  "schema": 1,
  "name": "@kamente/dsh-media-dev",
  "latest": "0.2.39",
  "publishedAt": "2026-12-10T07:00:00.000Z",
  "notes": { "zh": ["编排支持逐段裁剪", "本机参考图上限 10 MB"] },
  "tarball": {
    "url": "releases/kamente-dsh-media-dev-0.2.39.tgz",
    "sha256": "…64 位小写 hex…",
    "size": 276258
  }
}
```

插件 6 小时缓存一次清单；面板里的「立即检查」强制绕过缓存。`tarball.url` 是相对路径，
插件按清单地址解析成绝对地址，所以换域名不用重发旧清单。

## 回滚

把 `update.json` 的 `latest` 改回上一个版本号，并确认对应的 tgz 还在 `releases/` 里。
旧的 tgz **不要删**：回滚就是改一个指针。

```bash
git checkout gh-pages
$EDITOR update.json          # latest: "0.2.38"
git commit -am "rollback to 0.2.38" && git push
```

## 手动发（GitHub 不可用或想先本地验）

```bash
node scripts/release.mjs --notes-file notes.txt
# dist/update.json + dist/releases/*.tgz
```

把这两个文件按相对路径放到任意静态目录，再把插件设置里的 `updateURL` 指过去即可。
清单协议本身见 [UPDATE.md](UPDATE.md)。

## 排查

| 现象 | 原因 | 处理 |
|---|---|---|
| 面板一直「检查中/查不到」 | 清单 404，或 Pages 还没启用 | 浏览器直接打开 `update.json` 看是不是 JSON；弹窗里的「已尝试」会列出试过的主机 |
| 有新版但点下载报 sha256 不符 | 清单与包不是同一次发布产生的 | 重跑 workflow，哈希只认脚本算的 |
| 一键升级报 `no-service` | 该 DSH 没有 `pluginManager` 服务 | 用「复制指令」交给助手装 |
| 装完版本号没变 | 窗口没重开，Host 半侧还是旧代码 | 重开 DSH 窗口 |
| Windows 上 git 报 `schannel: SEC_E_NO_CREDENTIALS` | Git 用了 schannel，凭据库被沙箱挡住 | `git -c http.sslBackend=openssl <命令>` |

## 国内网络

清单默认从 GitHub Pages 取（实测 5/5、294ms），失败时自动回退到自有域名
（`www.kamente.com`，5/5、106ms）。把同一份 `update.json` 与 `releases/` 放到
`https://www.kamente.com/media/update/` 就是镜像，插件无需任何额外配置。

**不要**把清单放在 `raw.githubusercontent.com`：国内实测只有 3/6 可达。git 安装走
`codeload.github.com`（实测 6/6，620ms 起），能装但偏慢；包体积只有几百 KB，通常
可以接受。SSH 的 22 与 443 两个端口实测都能握手，需要时用 `ssh.github.com:443` 兜底。
