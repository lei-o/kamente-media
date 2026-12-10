/**
 * 本机文件：点一下就开操作系统的文件对话框。
 *
 * 0.2.40：参考图 / 首帧 / 尾帧不再先弹一个「作品网格」再让用户去角落找「本机文件」
 * ——直接在系统对话框里挑，和任何桌面软件一样。面板拿到的仍是 data URL：它跟着
 * JSON 请求走，服务端不需要另开上传端点；`LOCAL_LIMIT_MB` 挡住那种顺手选了 40 MB
 * 原片、再被网关拒掉的情况。
 *
 * 用隐藏的 `<input type="file">` 而不是 DSH 的某个服务：宿主没有把「系统文件对话框」
 * 暴露给插件，而 file input 就是浏览器里唯一能调起它的东西（Electron 里弹的也是
 * Windows 自己的打开对话框）。
 */

export const LOCAL_LIMIT_MB = 10
const LOCAL_LIMIT_BYTES = LOCAL_LIMIT_MB * 1024 * 1024

/** File → data URL；读不出来返回空串，由调用方给一句人话。 */
function readAsDataUrl(file) {
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => resolve('')
    reader.readAsDataURL(file)
  })
}

/**
 * 选一张本机图片。
 *
 * resolve 三种结果：
 *   null                  —— 用户取消了（什么都不该发生）
 *   { error }             —— 选是选了，但这张用不了（太大 / 读不出来）
 *   { asset: { value, url, name } } —— 成功；value 直接进请求体
 */
export function pickLocalImage({ accept = 'image/*' } = {}) {
  return new Promise((resolve) => {
    let settled = false
    const input = document.createElement('input')
    const finish = (value) => {
      if (settled) return
      settled = true
      input.remove()
      resolve(value)
    }

    input.type = 'file'
    input.accept = accept
    input.setAttribute('aria-hidden', 'true')
    // 不 display:none：个别内核不给隐藏的 input 弹对话框。挪到视口外，尺寸压到 1px。
    input.style.cssText = 'position:fixed;left:-1000px;top:0;width:1px;height:1px;opacity:0;pointer-events:none'

    input.addEventListener('change', async () => {
      const file = input.files?.[0]
      if (!file) return finish(null)
      if (file.size > LOCAL_LIMIT_BYTES) {
        const mb = (file.size / 1024 / 1024).toFixed(1)
        return finish({ error: `${file.name} 是 ${mb} MB，超过 ${LOCAL_LIMIT_MB} MB 上限；请先压缩或裁切后再选` })
      }
      const dataUrl = await readAsDataUrl(file)
      if (!dataUrl) return finish({ error: `读取 ${file.name} 失败，换一张试试` })
      finish({ asset: { value: dataUrl, url: dataUrl, name: file.name } })
    })

    // Chromium 在「取消」时发 cancel；更老的内核不发，靠 change 永远不触发来兜底，
    // input 留在 DOM 里也无害（同一时刻只会有一个）。
    input.addEventListener('cancel', () => finish(null))

    document.body.appendChild(input)
    input.click()
  })
}
