/**
 * Workspace state for the React panel: bootstrap (config + caps + ffmpeg), the
 * works index, task polling, and the actions every tab shares.
 *
 * One hook owns the data so tabs stay presentational; the API contract is
 * docs/API.md and nothing here talks to the gateway directly.
 */
import { useState, useEffect, useRef, useCallback } from './runtime.js'
import { api } from './runtime.js'

const PAGE = 24
const ACTIVE = new Set(['queued', 'running', 'downloading'])

export function useWorkspace({ initialTab = 'work', initialMode = 'img', initialWorkId = null } = {}) {
  const client = api()

  const [phase, setPhase] = useState('loading')
  const [error, setError] = useState(null)
  const [config, setConfig] = useState(null)
  const [keyState, setKeyState] = useState({ configured: false })
  const [caps, setCaps] = useState(null)
  const [ffmpeg, setFfmpeg] = useState(null)
  // 服务端上报的版本（/api/config 的 `version`，读的是它自己那份 package.json）。
  // 设置页页头右上角显示的就是它。
  const [version, setVersion] = useState(null)
  // 输出目录的绝对路径：配置里存的是相对值（`kamente-output`），设置页要显示
  // 它到底落在哪，所以单独留一份服务端 resolve 过的。
  const [outputPath, setOutputPath] = useState('')

  const [tab, setTab] = useState(initialTab)
  const [mode, setMode] = useState(initialMode)

  const [workItems, setWorkItems] = useState([])
  const [workCursor, setWorkCursor] = useState(null)
  const [workKind, setWorkKind] = useState('')
  const [workQuery, setWorkQuery] = useState('')
  const [workLoading, setWorkLoading] = useState(false)
  const [workError, setWorkError] = useState(null)
  const [folders, setFolders] = useState([])
  const [focusId, setFocusId] = useState(initialWorkId)

  const [tasks, setTasks] = useState([])
  const [ideas, setIdeas] = useState([])
  const [favorites, setFavorites] = useState({ items: [], folders: [], folder: '', kind: 'video', loading: false })
  // Cross-tab handoffs: 作品 → 工作台 (用这张做视频 / 重新生成) and → 编排 (加入编排).
  const [benchSeed, setBenchSeed] = useState(null)
  const [clipQueue, setClipQueue] = useState([])

  const lastPhases = useRef(new Map())
  const queryRef = useRef({ kind: '', q: '' })

  const bootstrap = useCallback(async () => {
    setPhase('loading')
    try {
      const [configBody, capsBody, ffmpegBody] = await Promise.all([
        client.config(),
        client.caps(),
        client.ffmpeg().catch(() => null),
      ])
      setConfig(configBody.config)
      setKeyState(configBody.key ?? { configured: false })
      setCaps(capsBody)
      setFfmpeg(ffmpegBody)
      setVersion(configBody.version ?? null)
      if (configBody.outputDir) setOutputPath(configBody.outputDir)
      setPhase('ready')
    } catch (failure) {
      setError(String(failure?.message ?? failure))
      setPhase('error')
    }
  }, [client])

  useEffect(() => {
    bootstrap()
  }, [bootstrap])

  useEffect(() => {
    client
      .ideas()
      .then((body) => setIdeas(body.items ?? []))
      .catch(() => setIdeas([]))
  }, [client])

  const loadWorks = useCallback(
    async ({ kind = workKind, q = workQuery, reset = true } = {}) => {
      queryRef.current = { kind, q }
      setWorkLoading(true)
      setWorkError(null)
      try {
        const body = await client.works({ kind, q, limit: PAGE, cursor: reset ? undefined : workCursor ?? undefined })
        if (reset) {
          setWorkItems(body.items ?? [])
          setWorkCursor(body.nextCursor ?? null)
        } else {
          setWorkItems((current) => {
            const seen = new Set(current.map((item) => item.id))
            return [...current, ...(body.items ?? []).filter((item) => !seen.has(item.id))]
          })
          setWorkCursor(body.nextCursor ?? null)
        }
        setFolders(body.folders ?? [])
      } catch (failure) {
        setWorkError(String(failure?.message ?? failure))
      } finally {
        setWorkLoading(false)
      }
    },
    [client, workKind, workQuery, workCursor],
  )

  useEffect(() => {
    if (phase === 'ready') loadWorks({ kind: '', q: '', reset: true })
  }, [phase])

  // ---- task polling: 1s while something is active, stopped otherwise --------
  useEffect(() => {
    if (phase !== 'ready') return undefined
    let alive = true
    let timer = null

    const tick = async () => {
      try {
        const body = await client.tasks()
        if (!alive) return
        const items = body.items ?? []
        setTasks(items)
        let finished = false
        for (const task of items) {
          const previous = lastPhases.current.get(task.id)
          if (previous && ACTIVE.has(previous) && !ACTIVE.has(task.phase)) finished = true
          lastPhases.current.set(task.id, task.phase)
        }
        if (finished) {
          const { kind, q } = queryRef.current
          loadWorks({ kind, q, reset: true })
        }
      } catch {
        /* the service may be restarting; the next tick retries */
      }
      if (!alive) return
      const stillActive = [...lastPhases.current.values()].some((value) => ACTIVE.has(value))
      if (stillActive) timer = setTimeout(tick, 1000)
      else timer = setTimeout(tick, 2500)
    }

    tick()
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
    }
  }, [phase, client, loadWorks])

  const generate = useCallback(
    async (payload) => {
      const body = await client.generate(payload)
      if (body?.task) {
        lastPhases.current.set(body.task.id, body.task.phase)
        setTasks((current) => [body.task, ...current.filter((task) => task.id !== body.task.id)])
      }
      return body?.task ?? null
    },
    [client],
  )

  const renderFilm = useCallback(
    async (payload) => {
      const body = await client.renderFilm(payload)
      if (body?.task) {
        lastPhases.current.set(body.task.id, body.task.phase)
        setTasks((current) => [body.task, ...current.filter((task) => task.id !== body.task.id)])
      }
      return body?.task ?? null
    },
    [client],
  )

  const cancelTask = useCallback(
    async (id) => {
      try {
        const body = await client.cancel(id)
        if (body?.task) {
          lastPhases.current.set(id, body.task.phase)
          setTasks((current) => current.map((task) => (task.id === id ? body.task : task)))
        }
      } catch {
        /* already finished */
      }
    },
    [client],
  )

  const saveConfig = useCallback(
    async (patch) => {
      const body = await client.saveConfig(patch)
      setConfig(body.config)
      setKeyState(body.key ?? { configured: false })
      if (body.outputDir) setOutputPath(body.outputDir)
      return body
    },
    [client],
  )

  /** 眼睛点开那一下：明文只在这次请求里出现，不落进 store。 */
  const revealKey = useCallback(async () => client.revealKey(), [client])

  /** 一键安装 / 更新 ffmpeg：立刻返回进度，真正的下载在服务端后台跑。 */
  const installFfmpeg = useCallback(
    async (options = {}) => {
      const body = await client.installFfmpeg(options)
      if (body?.install) setFfmpeg((current) => ({ ...(current ?? {}), install: body.install }))
      return body
    },
    [client],
  )

  /** 重新检测 / 轮询安装进度：都是重读 /api/ffmpeg。 */
  const ffmpegStatus = useCallback(async () => {
    const body = await client.ffmpeg()
    setFfmpeg(body)
    return body
  }, [client])

  const refreshCaps = useCallback(async () => {
    const body = await client.refreshCaps()
    setCaps(body)
    return body
  }, [client])

  /** Re-read the capability table without poking the gateway (protocol switch). */
  const reloadCaps = useCallback(async () => {
    const body = await client.caps()
    setCaps(body)
    return body
  }, [client])

  const clearKey = useCallback(async () => {
    const body = await client.saveConfig({ clearApiKey: true })
    setKeyState(body.key ?? { configured: false })
    return body
  }, [client])

  const loadFavorites = useCallback(
    async ({ folder = favorites.folder, kind = favorites.kind } = {}) => {
      setFavorites((current) => ({ ...current, loading: true }))
      try {
        const body = await client.favorites({ kind, folder: folder || undefined })
        setFavorites({
          items: body.items ?? [],
          folders: body.folders ?? [],
          folder,
          kind,
          loading: false,
        })
      } catch {
        setFavorites((current) => ({ ...current, loading: false }))
      }
    },
    [client, favorites.folder, favorites.kind],
  )

  const toggleFavorite = useCallback(
    async (work, folder) => {
      const body = await client.favorite(work.id, { favorite: !work.favorite, folder })
      setWorkItems((current) => current.map((item) => (item.id === work.id ? body.work : item)))
      loadFavorites()
      return body.work
    },
    [client, loadFavorites],
  )

  /**
   * 批量彻底删除。作品页的多选删除是唯一的入口：卡片上不再有单张删除，
   * 所以这里也只有批量这一个动作。
   *
   * 列表先在本地摘掉（用户看得见立即生效），收藏夹因为可能还挂着这些作品，
   * 重新拉一次。分页游标是偏移量，删掉的条目会让后面的页往前挪——所以已经
   * 翻过页的时候干脆从头拉一遍，宁可回到第一页也不要跳几条。
   */
  const removeWorks = useCallback(
    async (ids, modeArg = 'both') => {
      const body = await client.deleteWorks(ids, modeArg)
      const gone = new Set(body?.removed ?? ids)
      if (modeArg === 'files') {
        setWorkItems((current) =>
          current.map((item) => (gone.has(item.id) ? { ...item, status: 'missing', files: [] } : item)),
        )
      } else {
        setWorkItems((current) => current.filter((item) => !gone.has(item.id)))
      }
      loadFavorites()
      if (workCursor) await loadWorks({ kind: workKind, q: workQuery, reset: true })
      return body
    },
    [client, loadFavorites, loadWorks, workCursor, workKind, workQuery],
  )

  const openWork = useCallback((work) => {
    setFocusId(work.id)
    setTab('work')
  }, [])

  /** 用这张做视频 / 重新生成: hand the values to 工作台 and switch there. */
  const seedBench = useCallback((seed) => {
    setBenchSeed({ ...seed, version: Date.now() })
    if (seed.mode) setMode(seed.mode)
    setTab('bench')
  }, [])

  /** 加入编排: queue the clip for the 编排 panel and switch there. */
  const addClip = useCallback((work) => {
    setClipQueue((current) => (current.some((item) => item.id === work.id) ? current : [...current, work]))
    setMode('cut')
    setTab('bench')
  }, [])

  const clearClipQueue = useCallback(() => setClipQueue([]), [])

  const activeTasks = tasks.filter((task) => ACTIVE.has(task.phase))

  return {
    api: client,
    phase,
    error,
    bootstrap,
    config,
    key: keyState,
    caps,
    ffmpeg,
    version,
    outputPath,
    setFfmpeg,
    revealKey,
    installFfmpeg,
    ffmpegStatus,
    tab,
    setTab,
    mode,
    setMode,
    tasks,
    activeTasks,
    generate,
    renderFilm,
    cancelTask,
    saveConfig,
    refreshCaps,
    reloadCaps,
    clearKey,
    works: {
      items: workItems,
      cursor: workCursor,
      kind: workKind,
      q: workQuery,
      loading: workLoading,
      error: workError,
      folders,
      focusId,
      setKind: (kind) => {
        setWorkKind(kind)
        loadWorks({ kind, q: workQuery, reset: true })
      },
      setQuery: (q) => {
        setWorkQuery(q)
        loadWorks({ kind: workKind, q, reset: true })
      },
      loadMore: () => loadWorks({ kind: workKind, q: workQuery, reset: false }),
      reload: () => loadWorks({ kind: workKind, q: workQuery, reset: true }),
      setFocus: setFocusId,
      openWork,
    },
    ideas,
    favorites,
    loadFavorites,
    toggleFavorite,
    removeWorks,
    benchSeed,
    seedBench,
    clipQueue,
    clearClipQueue,
    addClip,
  }
}
