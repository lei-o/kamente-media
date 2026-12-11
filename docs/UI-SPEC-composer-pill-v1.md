# 对话内模型胶囊 —— 设计稿 v1（待确认）

在聊天输入框右侧放「图片 / 视频默认模型」两颗胶囊，点开即切；设置页加一个开关统一控制是否显示。
效果图：`docs/ui/composer-pill-v1.html`（浏览器直接打开，可点）。

---

## 1. 目标

| # | 目标 | 判定 |
|---|---|---|
| 1 | 不进设置就能看到当前默认模型 | 输入框右侧直接显示两颗胶囊，各带模型短名 |
| 2 | 不进设置就能切换默认模型 | 点胶囊 → 菜单里选一个 → 立即生效（不点保存） |
| 3 | 不想看的时候彻底消失 | 设置页「对话显示」关 → 胶囊不渲染，不占位 |
| 4 | 两个默认值一起管 | 一个开关管两颗胶囊，不做「图片胶囊开关 / 视频胶囊开关」 |

不做：胶囊里改尺寸 / 张数 / 水印（仍然只在设置页和工作台里改）。

## 2. 交互结构

```
输入框                                   ┌ 图片模型 ────────────┐
 ┌──────────────────────────────────────┐ │ 切换后立即生效        │
 │ 发消息或创建任务，/ 调用指令，@ …     │ │ ✓ Seedream 5.5       │
 │                                      │ │   Seedream 5.0       │
 │ ＋  工作区内修改        [▣ Seedream 5.5 ⌃][▣ Seedance 2.5 ⌄] │
 └──────────────────────────────────────┘ │   SeedEdit 5.0       │
                                          └──────────────────────┘
```

- 胶囊顺序：**图片 → 视频 → 宿主的模型选择器**（`conversation.input.right` 槽，`order` 排在 dsh-image-gen 的 10/20 之后）。
- 点胶囊：开自己的菜单；再点收起。
- 点菜单项：**立即** `POST /kamente-api/config`，成功后菜单关闭、胶囊文字换成新模型；没有「保存」按钮。
- 点空白处 / Esc / 滚动 / 窗口缩放：关闭菜单（同宿主其它弹层的习惯）。

## 3. 几何与文案

| 项 | 值 |
|---|---|
| 胶囊 | 28×28、圆角 8（`--dsw-radius-sm`）、图标 15、无描边无文字；悬停 / 打开才浮出 `--dsw-alias-interactive-bg-hover` |
| 当前模型 | 不再印在胶囊上：进 `title` / `aria-label`（「图片默认模型：Seedream 5.5」），菜单打开后由对勾回答 |
| 窄屏 | 不需要再压：本来就是一颗 28px 图标（0.2.51 删掉了「容器 <700px 收成图标」那条规则） |
| 菜单 | 宽 **170**（`box-sizing:border-box`，含内边距）；其余照宿主的模型菜单（`ModelSelect.module.css`）：圆角 `--dsw-radius-lg`(16)、内边距 4、`--dsw-elevation-prominent` 阴影（描边色取 `--dsw-alias-border-l1`）、最小宽 240 / 最宽 320 |
| 菜单项 | 高 34、圆角 `--dsw-radius-md`(12)、内边距 5/7、13/18 字；悬停 `--dsw-alias-interactive-bg-hover`；**选中不铺底色**，只有行尾一枚 14px 对勾（宿主那套就是这么表达的） |
| 菜单头 | 12/18：标题 `label-tertiary` +「切换后立即生效」`label-caption` |
| 位置 | 以胶囊为锚点向上弹（底部对齐胶囊上沿 -8），宿主 composer 有 transform，所以用 `fixed` + 探针取原点 |
| 颜色 | 全部走宿主 `--dsw-alias-*` 令牌并带 fallback，明暗两套都跟宿主 |
| 设置开关 | 挂在各自模型下拉右侧，同一行连着读：图片行 364 下拉 + 8 + 「对话显示 [关\|开]」128 + 8 + 「水印 [关\|开]」105 = 613；视频行 364 + 8 + 「对话显示」128 = 500。两行下拉同一 x、同一宽，开关同一高（32） |

文案（zh / en）：

| 键 | 中文 | English |
|---|---|---|
| 图片胶囊 tooltip | 图片默认模型 | Default image model |
| 视频胶囊 tooltip | 视频默认模型 | Default video model |
| 菜单头 | 图片模型 / 视频模型 | Image model / Video model |
| 菜单副标题 | 切换后立即生效 | Applies immediately |
| 设置开关 ×2 | 对话显示（图片 / 视频各一颗，挂在各自模型行右侧；图片行紧跟水印） | Show in chat (one per model row) |
| 设置开关 tooltip | 在对话输入框右侧显示图片 / 视频模型胶囊，切换后立即生效 | Show this model pill beside the composer |

## 4. 状态

| 状态 | 表现 |
|---|---|
| 首次加载 | 不渲染（读到 `/config` 再出现），避免先闪一个空胶囊 |
| 正常 | 图标 + 模型短名 + 向下箭头 |
| 菜单打开 | 胶囊边框变品牌色、图标变品牌色、箭头翻向上 |
| 切换中 | 该菜单项右侧转圈，其余项禁用；一次只允许一个写 |
| 切换失败 | 菜单不关，选项回滚，底部一行红字（`保存失败：HTTP 503 …`），可重试 |
| 服务未就绪（读不到 config） | **什么都不渲染** —— 开关值未知，不猜；已启用过的页面读失败时保留上一次成功的值 |
| OpenAI 协议 | 没有视频模型 → 视频胶囊整颗不渲染；`videoModel` 由服务端 `normalizeConfig` 清空 |
| 只有一个可选模型 | 胶囊照常显示，菜单一行（选中态）——「当前默认是哪个」本身就是信息 |
| 窄屏 | 只留图标 |

## 5. 数据流

```
挂载 → GET /kamente-media/api/config   （返回 config + caps，一次拿全）
        └─ 模块级缓存，两颗胶囊共用；菜单打开 / 页面重新可见 / 自己写完 各刷一次
选模型 → POST /kamente-media/api/config  { imageModel } 或 { videoModel }
        └─ 返回最新 config（含被夹取的 defaultImageSize/VideoSize）→ 覆盖缓存 → 重渲染
设置页保存 → 同一个 POST → 广播一次刷新，胶囊立刻出现/消失（不用重开窗口）
```

- 读写都走本地服务的 `ConfigStore`（`config.json` 是权威副本），因此**工具用的模型和胶囊显示的是同一份**；`cordis.patch.yml` 仍按现有逻辑在后台镜像。
- 两个新配置字段 `showImagePill` / `showVideoPill`（boolean，默认都是 `false`）：`lib/config.js` 的 `DEFAULT_CONFIG` / `normalizeConfig` / `CONFIG_FIELDS`，`index.js` 的 `Config` schema 与 `configFromPlugin`。设置页两颗开关各写一个字段，客户端按字段分别决定渲染哪颗胶囊。

## 6. 实现清单（确认后动手）

1. `lib/config.js`、`index.js`：新字段 `showImagePill` / `showVideoPill`。
2. `client.src.js`：
   - `TEXT` 补文案；`createPlugin()` 里注册 `conversation.input.right` 的两颗胶囊；
   - `Pill` 组件 + 菜单（fixed 锚点、点外/Esc/滚动关闭、焦点还回按钮）；
   - 胶囊样式块（`data-kamente="pill"`，只挂一次）；
   - 模块级 config 缓存 + 订阅，`SettingsMount` 保存后广播。
3. `panel/settings.js`：图片、视频两行的下拉框右侧各挂一颗「对话显示 [关|开]」；水印紧接图片行那颗「对话显示」之后，同一行连读（图片行因此没有右侧轨道内容，按满宽行排）。
4. `panel/data.js`：复用 `config()` / `saveConfig()`，不需要新接口。
5. 验证：`node scripts/build-client.mjs --check` → `test/plugin.mjs`、`test/smoke.mjs` → 装本地包 → 1440/900/640 三个宽度明暗各截一张。

## 7. 已验证（0.2.47）

用 `node test/client-harness.mjs 47341` 起开发壳，`?view=pill` 把**真实 client.js** 渲染进一个模拟 composer：

| 检查 | 结果 |
|---|---|
| 默认两颗胶囊、文字取能力表 label | ✓ Seedream 5.5 / Seedance 2.5 |
| 点胶囊弹菜单、当前项打勾、焦点落在当前项 | ✓ |
| 选另一项 → 写入 `/api/config`、胶囊文字立即变、菜单关闭 | ✓ `imageModel` 落成 `doubao-seedream-5.0` |
| Esc 关闭、`aria-expanded` 归位 | ✓ |
| 容器 660px → 两颗都压成 28px 图标 | ✓ |
| on=0 两个开关都关 → 一个胶囊都不渲染 | ✓ |
| on=image 只开图片 → 只渲染图片胶囊 | ✓ |
| 设置页图片行 = 下拉 + 对话显示 + 水印，视频行 = 下拉 + 对话显示 | ✓（真实 SettingsForm 渲染；两行下拉同 364，开关同高 32，行内 8px 间距） |
| 宿主镜像 | 保存经 `configEditor.edit`，`cordis.patch.yml` 里出现 `showImagePill` / `showVideoPill`（安装后第一次保存可能被 HMR 事务拒绝，按既有逻辑下次启动补齐） |

## 8. 待定

- 方案 A（双胶囊，本稿）/ B（单胶囊 + 双栏菜单）/ C（只读胶囊，只能去设置里改）。
- 开关默认值：`false`（装完不打扰）还是 `true`（装上就能看见）。
## 9. 0.2.50：弹层换成宿主的菜单材料

用户的原话是「弹层样式对齐宿主菜单」。宿主的模型下拉由 `@deepseek-ai/dsh-client-ui-model-selection`
里的 `MenuSurface` / `MenuGroup` 画，数字全在 `ModelSelect.module.css` 和 ui-theme 的令牌表里，
所以这里不再自算一套，而是照抄：

| 弹层 | 宿主的值 | 这里 |
|---|---|---|
| 圆角 | `--dsw-radius-lg` = 16 | `var(--dsw-radius-lg,16px)` |
| 内边距 | 4 | 4 |
| 面 | `bg-layer-3` + `--dsw-elevation-prominent`，描边色 `border-l1` | 同一组（带 fallback） |
| 最小宽 | 240 | `min(240px, 100vw - 24px)` |
| 行高 / 圆角 | 34 / `--dsw-radius-md` = 12 | 34 / `var(--dsw-radius-md,12px)` |
| 行内边距 / 间距 | 5/7、gap 6 | 同 |
| 字 | 13/18/400，`label-primary` | 同 |
| 悬停 | `interactive-bg-hover`（明 `#2631480f` / 暗 `#ffffff14`） | 同 |
| 选中 | **不铺底色**，行尾 14px 对勾 `label-primary` | 同（原来的品牌色底去掉了） |
| 组标签 | 12/18 `label-tertiary` / `label-caption` | 菜单头那行 |

踩过的坑：`--dsw-elevation-prominent` 里有一段 `--dsw-elevation-stroke`，它读的是
`--dsw-elevation-stroke-color`；宿主自己也在菜单上重声明这个变量，所以这里同样声明成
`--dsw-alias-border-l1`，明暗两套的描边才对得上。
## 10. 0.2.51：只剩一颗图标，弹层收到 200

用户的原话：「只有一个图标，只有点击这个图标的时候弹层，弹层的长度缩小 40%」。先在
`docs/ui/composer-pill-v2.html` 里做了对比稿（152 宽 / 200 宽两版、描边 / 无描边两种图标），
确认后定的是 **无描边图标 + 200 宽弹层**。

| 项 | 0.2.50 | 0.2.51 |
|---|---|---|
| 收起 | 图标 + 模型名 + 箭头（96–150 宽，带描边） | 只有图标，28×28、圆角 8、无描边 |
| 悬停 / 打开 | 描边和图标转品牌色 | 浮出 `interactive-bg-hover` 底色，图标转 `label-primary` |
| 当前模型 | 印在胶囊上 | 进 `title` / `aria-label` |
| 弹层宽 | 248（min-width 240） | 200（`box-sizing:border-box`） |
| 窄屏收缩 | 容器 <700px 收成图标 | 删掉——本来就是图标 |

**宽度定过三档**：0.2.51 先用 200（-19%），用户看过真实渲染后嫌宽，0.2.53 再收 15% 到 170（-31%）。152 放不下「切换后立即生效」这半句副标题，
170 是副标题还能一行读完的下限（header 内容量到 162，容器内宽 162，刚好放得下）。

**新增的防溢出**：锚点还是图标左沿，但图标本来就在输入框最右边，200 宽的弹层在窄窗口里会顶出
窗口 —— 打开后用 `useLayoutEffect` 量一次真实右沿，超了就把 `left` 整体左移（`innerWidth - 12`
那条线）。窗口变宽时 `resize` 会重新锚定，弹层自己回来。
