const DB_NAME = 'auralis-stem-cache'
const DB_VERSION = 1
const BLOB_STORE = 'blobs'
const META_STORE = 'meta'
const MAX_SINGLE_FILE_BYTES = 120 * 1024 * 1024
const MAX_CACHE_BYTES = 350 * 1024 * 1024

interface StemMeta {
  key: string
  size: number
  contentType: string
  lastAccessed: number
  savedAt: number
}

interface CachedFetchResult {
  ok: boolean
  status: number
  statusText: string
  blob: Blob
  contentType: string
}

let dbPromise: Promise<IDBDatabase | null> | null = null
const inFlightFetches = new Map<string, Promise<CachedFetchResult>>()

function toResponse(result: CachedFetchResult): Response {
  const body = [204, 205, 304].includes(result.status) ? null : result.blob
  return new Response(body, {
    status: result.status,
    statusText: result.statusText,
    headers: { 'Content-Type': result.contentType },
  })
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  if (dbPromise) return dbPromise

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(BLOB_STORE)) {
          db.createObjectStore(BLOB_STORE)
        }
        if (!db.objectStoreNames.contains(META_STORE)) {
          db.createObjectStore(META_STORE, { keyPath: 'key' })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })

  return dbPromise
}

export function getStemCacheKey(url: string): string {
  try {
    const parsed = new URL(url)
    if (
      parsed.pathname.includes('/storage/v1/object/sign/') ||
      parsed.pathname.includes('/storage/v1/object/authenticated/')
    ) {
      return `${parsed.origin}${parsed.pathname}`
    }
  } catch {
    return url
  }
  return url
}

async function getCachedStem(key: string): Promise<{ blob: Blob; contentType: string } | null> {
  const db = await openCacheDb()
  if (!db) return null

  return new Promise((resolve) => {
    try {
      const tx = db.transaction([BLOB_STORE, META_STORE], 'readwrite')
      const blobReq = tx.objectStore(BLOB_STORE).get(key)
      const metaReq = tx.objectStore(META_STORE).get(key)

      let blob: Blob | undefined
      let meta: StemMeta | undefined

      blobReq.onsuccess = () => {
        blob = blobReq.result as Blob | undefined
      }
      metaReq.onsuccess = () => {
        meta = metaReq.result as StemMeta | undefined
        if (meta) {
          tx.objectStore(META_STORE).put({ ...meta, lastAccessed: Date.now() })
        }
      }

      tx.oncomplete = () => {
        if (blob && blob.size > 0) {
          resolve({
            blob,
            contentType: meta?.contentType || blob.type || 'application/octet-stream',
          })
        } else {
          resolve(null)
        }
      }
      tx.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function pruneCacheIfNeeded(db: IDBDatabase): Promise<void> {
  const allMeta = await new Promise<StemMeta[]>((resolve) => {
    try {
      const tx = db.transaction(META_STORE, 'readonly')
      const req = tx.objectStore(META_STORE).getAll()
      req.onsuccess = () => resolve((req.result as StemMeta[]) || [])
      req.onerror = () => resolve([])
    } catch {
      resolve([])
    }
  })

  let totalBytes = allMeta.reduce((sum, item) => sum + (item.size || 0), 0)
  if (totalBytes <= MAX_CACHE_BYTES) return

  const sorted = [...allMeta].sort((a, b) => a.lastAccessed - b.lastAccessed)
  const keysToDelete: string[] = []
  for (const item of sorted) {
    if (totalBytes <= MAX_CACHE_BYTES) break
    keysToDelete.push(item.key)
    totalBytes -= item.size || 0
  }

  if (!keysToDelete.length) return

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([BLOB_STORE, META_STORE], 'readwrite')
      const blobs = tx.objectStore(BLOB_STORE)
      const metas = tx.objectStore(META_STORE)
      for (const k of keysToDelete) {
        blobs.delete(k)
        metas.delete(k)
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

async function setCachedStem(key: string, blob: Blob, contentType: string): Promise<void> {
  if (blob.size === 0 || blob.size > MAX_SINGLE_FILE_BYTES) return
  const db = await openCacheDb()
  if (!db) return

  const now = Date.now()
  const meta: StemMeta = {
    key,
    size: blob.size,
    contentType,
    lastAccessed: now,
    savedAt: now,
  }

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([BLOB_STORE, META_STORE], 'readwrite')
      tx.objectStore(BLOB_STORE).put(blob, key)
      tx.objectStore(META_STORE).put(meta)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })

  await pruneCacheIfNeeded(db)
}

export async function fetchWithStemCache(
  url: string,
  options?: { refreshUrl?: () => Promise<string | null> }
): Promise<Response> {
  const key = getStemCacheKey(url)
  const cached = await getCachedStem(key)
  if (cached) {
    return new Response(cached.blob, {
      status: 200,
      headers: { 'Content-Type': cached.contentType },
    })
  }

  const existing = inFlightFetches.get(key)
  if (existing) {
    return toResponse(await existing)
  }

  const fetchPromise = (async (): Promise<CachedFetchResult> => {
    let res = await fetch(url)
    let cacheKey = key
    if ((res.status === 400 || res.status === 401 || res.status === 403) && options?.refreshUrl) {
      const freshUrl = await options.refreshUrl()
      if (freshUrl) {
        cacheKey = getStemCacheKey(freshUrl)
        res = await fetch(freshUrl)
      }
    }

    const blob = await res.blob()
    const contentType = res.headers.get('content-type') || blob.type || 'application/octet-stream'
    if (res.ok) {
      void setCachedStem(cacheKey, blob, contentType)
    }

    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      blob,
      contentType,
    }
  })().finally(() => {
    inFlightFetches.delete(key)
  })

  inFlightFetches.set(key, fetchPromise)
  return toResponse(await fetchPromise)
}

export async function deleteJobStemsFromCache(jobId: string): Promise<void> {
  const db = await openCacheDb()
  if (!db) return

  const needle = `/${jobId}/`
  const allMeta = await new Promise<StemMeta[]>((resolve) => {
    try {
      const tx = db.transaction(META_STORE, 'readonly')
      const req = tx.objectStore(META_STORE).getAll()
      req.onsuccess = () => resolve((req.result as StemMeta[]) || [])
      req.onerror = () => resolve([])
    } catch {
      resolve([])
    }
  })

  const keys = allMeta.filter((m) => m.key.includes(needle)).map((m) => m.key)
  if (!keys.length) return

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([BLOB_STORE, META_STORE], 'readwrite')
      const blobs = tx.objectStore(BLOB_STORE)
      const metas = tx.objectStore(META_STORE)
      for (const k of keys) {
        blobs.delete(k)
        metas.delete(k)
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

export async function getStemCacheStats(): Promise<{ count: number; totalBytes: number }> {
  const db = await openCacheDb()
  if (!db) return { count: 0, totalBytes: 0 }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(META_STORE, 'readonly')
      const req = tx.objectStore(META_STORE).getAll()
      req.onsuccess = () => {
        const items = (req.result as StemMeta[]) || []
        const totalBytes = items.reduce((sum, item) => sum + (item.size || 0), 0)
        resolve({ count: items.length, totalBytes })
      }
      req.onerror = () => resolve({ count: 0, totalBytes: 0 })
    } catch {
      resolve({ count: 0, totalBytes: 0 })
    }
  })
}

export async function clearStemCache(): Promise<void> {
  const db = await openCacheDb()
  if (!db) return

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([BLOB_STORE, META_STORE], 'readwrite')
      tx.objectStore(BLOB_STORE).clear()
      tx.objectStore(META_STORE).clear()
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}