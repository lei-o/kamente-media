// Workspace state: bootstrap, shared config, works, task polling and cross-tab handoffs.
import { useState, useEffect, useRef, useCallback, api } from './runtime.js'

const PAGE = 24
const ACTIVE = new Set(['queued', 'running', 'downloading'])
const TERMINAL = new Set(['done', 'failed', 'cancelled', 'interrupted'])
const EMPTY_FILTER = { kind: '', q: '' }

export function useWorkspace({ initialTab = 'bench', initialMode = 'img', initialWorkId = null } = {}) {
  const client = api()
  const [phase, setPhase] = useState('loading')
  const [error, setError] = useState(null)
  const [config, setConfig] = useState(null)
  const [key, setKey] = useState({ configured: false })
  const [caps, setCaps] = useState(null)
  const [ffmpeg, setFfmpeg] = useState(null)
  const [version, setVersion] = useState(null)
  const [outputPath, setOutputPath] = useState('')
  const [ideas, setIdeas] = useState([])
  const [tab, setTab] = useState(initialTab)
  const [mode, setMode] = useState(initialMode)

  const [items, setItems] = useState([])
  const [filter, setFilterState] = useState(EMPTY_FILTER)
  const [cursor, setCursor] = useState(null)
  const [workLoading, setWorkLoading] = useState(false)
  const [workError, setWorkError] = useState(null)
  const filterRef = useRef(EMPTY_FILTER)
  const cursorRef = useRef(null)
  const requestRef = useRef(0)

  const [tasks, setTasks] = useState([])
  const [pollKey, setPollKey] = useState(0)
  const phasesRef = useRef(new Map())
  const polledOnceRef = useRef(false)
  const [favTick, setFavTick] = useState(0)
  const [dataVersion, setDataVersion] = useState(0)
  const [benchSeed, setBenchSeed] = useState(null)
  const [clipQueue, setClipQueue] = useState([])

  const bootstrap = useCallback(async () => {
    setPhase('loading')
    setError(null)
    try {
      const [configBody, capsBody, ffmpegBody] = await Promise.all([client.config(), client.caps(), client.ffmpeg().catch(() => null)])
      setConfig(configBody.config)
      setKey(configBody.key ?? { configured: false })
      setCaps(capsBody)
      setFfmpeg(ffmpegBody)
      setVersion(configBody.version ?? null)
      setOutputPath(configBody.outputDir ?? '')
      setPhase('ready')
    } catch (failure) {
      setError(String(failure?.message ?? failure))
      setPhase('error')
    }
  }, [client])

  useEffect(() => { bootstrap() }, [bootstrap])

  useEffect(() => {
    let alive = true
    client.ideas().then((body) => alive && setIdeas(body.items ?? [])).catch(() => alive && setIdeas([]))
    return () => { alive = false }
  }, [client])

  const loadWorks = useCallback(async (reset = true) => {
    const request = ++requestRef.current
    setWorkLoading(true)
    setWorkError(null)
    try {
      const params = { ...filterRef.current, limit: PAGE }
      if (!reset && cursorRef.current) params.cursor = cursorRef.current
      const body = await client.works(params)
      if (request !== requestRef.current) return
      const incoming = body.items ?? []
      if (reset) setItems(incoming)
      else setItems((current) => [...current, ...incoming.filter((item) => !current.some((entry) => entry.id === item.id))])
      cursorRef.current = body.nextCursor ?? null
      setCursor(cursorRef.current)
    } catch (failure) {
      if (request === requestRef.current) setWorkError(String(failure?.message ?? failure))
    } finally {
      if (request === requestRef.current) setWorkLoading(false)
    }
  }, [client])

  useEffect(() => {
    if (phase === 'ready') loadWorks(true)
  }, [phase, loadWorks])

  useEffect(() => {
    const onCleared = () => {
      setItems([])
      cursorRef.current = null
      setCursor(null)
      setFavTick((value) => value + 1)
      setDataVersion((value) => value + 1)
    }
    window.addEventListener('kamente:output-cleared', onCleared)
    return () => window.removeEventListener('kamente:output-cleared', onCleared)
  }, [])

  // Poll tasks while the panel is open; a finished task refreshes the visible works once.
  useEffect(() => {
    if (phase !== 'ready') return undefined
    let alive = true
    let timer = null
    const tick = async () => {
      try {
        const body = await client.tasks()
        if (!alive) return
        const next = body.items ?? []
        setTasks(next)
        let changed = false
        for (const task of next) {
          const previous = phasesRef.current.get(task.id)
          if (polledOnceRef.current && ((previous && ACTIVE.has(previous) && TERMINAL.has(task.phase)) || !previous)) changed = true
          phasesRef.current.set(task.id, task.phase)
        }
        polledOnceRef.current = true
        if (changed) await loadWorks(true)
      } catch {
        // The service may be restarting; the next tick retries.
      }
      if (!alive) return
      timer = setTimeout(tick, [...phasesRef.current.values()].some((value) => ACTIVE.has(value)) ? 1000 : 3500)
    }
    tick()
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
    }
  }, [phase, client, loadWorks, pollKey])

  const setFilter = useCallback((patch) => {
    filterRef.current = { ...filterRef.current, ...patch }
    setFilterState(filterRef.current)
    loadWorks(true)
  }, [loadWorks])

  const reloadWorks = useCallback(() => loadWorks(true), [loadWorks])
  const loadMore = useCallback(() => loadWorks(false), [loadWorks])

  const track = (task) => {
    phasesRef.current.set(task.id, task.phase)
    setTasks((current) => [task, ...current.filter((item) => item.id !== task.id)])
    setPollKey((value) => value + 1)
  }

  const generate = useCallback(async (payload) => {
    const body = await client.generate(payload)
    if (body?.task) track(body.task)
    return body?.task ?? null
  }, [client])

  const renderFilm = useCallback(async (payload) => {
    const body = await client.renderFilm(payload)
    if (body?.task) track(body.task)
    return body?.task ?? null
  }, [client])

  const cancelTask = useCallback(async (id) => {
    try {
      const body = await client.cancel(id)
      if (body?.task) {
        setTasks((current) => current.map((task) => (task.id === id ? body.task : task)))
        setPollKey((value) => value + 1)
      }
    } catch { /* already finished */ }
  }, [client])

  const saveConfig = useCallback(async (patch) => {
    const body = await client.saveConfig(patch)
    setConfig(body.config)
    setKey(body.key ?? { configured: false })
    if (body.outputDir) setOutputPath(body.outputDir)
    return body
  }, [client])

  const clearKey = useCallback(async () => {
    const body = await client.saveConfig({ clearApiKey: true })
    setKey(body.key ?? { configured: false })
    return body
  }, [client])

  const installFfmpeg = useCallback(async (options = {}) => {
    const body = await client.installFfmpeg(options)
    if (body?.install) setFfmpeg((current) => ({ ...(current ?? {}), install: body.install }))
    return body
  }, [client])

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

  const reloadCaps = useCallback(async () => {
    const body = await client.caps()
    setCaps(body)
    return body
  }, [client])

  const toggleFavorite = useCallback(async (work, folder) => {
    const body = await client.favorite(work.id, { favorite: !work.favorite, folder })
    if (body?.work) {
      setItems((current) => current.map((item) => (item.id === work.id ? body.work : item)))
      setFavTick((value) => value + 1)
    }
    return body?.work ?? work
  }, [client])

  const removeWorks = useCallback(async (ids, modeArg = 'both') => {
    const body = await client.deleteWorks(ids, modeArg)
    const gone = new Set(body?.removed ?? ids)
    setItems((current) => current.filter((item) => !gone.has(item.id)))
    setFavTick((value) => value + 1)
    await loadWorks(true)
    return body
  }, [client, loadWorks])

  const deleteOutputDir = useCallback(async () => {
    const body = await client.deleteOutputDir()
    if (body?.ok !== false) window.dispatchEvent(new Event('kamente:output-cleared'))
    return body
  }, [client])

  const seedBench = useCallback((seed) => {
    setBenchSeed({ ...seed, version: Date.now() })
    if (seed.mode) setMode(seed.mode)
    setTab('bench')
  }, [])

  const addClip = useCallback((work) => {
    setClipQueue((current) => (current.some((item) => item.id === work.id) ? current : [...current, work]))
    setMode('cut')
    setTab('bench')
  }, [])

  const clearClipQueue = useCallback(() => setClipQueue([]), [])
  const activeTasks = tasks.filter((task) => ACTIVE.has(task.phase))

  return {
    api: client, phase, error, bootstrap, config, key, caps, ffmpeg, version, outputPath, ideas,
    tab, setTab, mode, setMode, tasks, activeTasks, generate, renderFilm, cancelTask,
    saveConfig, clearKey, refreshCaps, reloadCaps, revealKey: () => client.revealKey(), installFfmpeg, ffmpegStatus,
    favTick, dataVersion, toggleFavorite, removeWorks, deleteOutputDir,
    works: { items, filter, cursor, loading: workLoading, error: workError, setFilter, clearFilter: () => setFilter(EMPTY_FILTER), reload: reloadWorks, loadMore },
    benchSeed, seedBench, clipQueue, clearClipQueue, addClip,
  }
}
