// Native file dialog for reference images. Assets travel as data URLs in the JSON body.
export const LOCAL_LIMIT_MB = 10

export function pickLocalImage({ accept = 'image/*' } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      input.remove()
      resolve(value)
    }
    input.type = 'file'
    input.accept = accept
    input.setAttribute('aria-hidden', 'true')
    input.style.cssText = 'position:fixed;left:-1000px;top:0;width:1px;height:1px;opacity:0;pointer-events:none'
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      if (!file) return finish(null)
      if (file.size > LOCAL_LIMIT_MB * 1024 * 1024) {
        return finish({ error: `${file.name} 是 ${(file.size / 1024 / 1024).toFixed(1)} MB，超过 ${LOCAL_LIMIT_MB} MB 上限；请压缩后再选` })
      }
      const reader = new FileReader()
      reader.onload = () => finish(String(reader.result ?? '') ? { asset: { value: String(reader.result), url: String(reader.result), name: file.name } } : { error: `读取 ${file.name} 失败，换一张试试` })
      reader.onerror = () => finish({ error: `读取 ${file.name} 失败，换一张试试` })
      reader.readAsDataURL(file)
    })
    input.addEventListener('cancel', () => finish(null))
    document.body.appendChild(input)
    input.click()
  })
}
