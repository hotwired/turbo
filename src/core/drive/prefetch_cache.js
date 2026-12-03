import { LRUCache } from "../lru_cache"
import { toCacheKey } from "../url"
import { config } from "../config"

class PrefetchCache extends LRUCache {
  #prefetchTimeout = null
  #maxAges = {}
  #pausingRequests = new Set()

  constructor(size = 1) {
    super(size, toCacheKey)
  }

  get prefetchDelay() {
    return config.drive.prefetchDelay
  }

  // A prefetch sent while a non-GET request is in flight can carry the cookies that
  // request is about to change, and its response can then change them back.
  pause(request) {
    this.#pausingRequests.add(request)
    this.clear()
  }

  resume(request) {
    this.#pausingRequests.delete(request)
  }

  putLater(url, request, ttl, delay = this.prefetchDelay) {
    if (this.#pausingRequests.size > 0) return

    if (delay > 0) {
      this.#prefetchTimeout = setTimeout(() => {
        this.#perform(url, request, ttl)
        this.#prefetchTimeout = null
      }, delay)
    } else {
      this.#perform(url, request, ttl)
    }
  }

  #perform(url, request, ttl) {
    request.perform()
    this.put(url, request, ttl)
  }

  put(url, request, ttl = cacheTtl) {
    super.put(url, request)
    this.#maxAges[toCacheKey(url)] = new Date(new Date().getTime() + ttl)
  }

  clear() {
    super.clear()
    if (this.#prefetchTimeout) clearTimeout(this.#prefetchTimeout)
  }

  evict(key) {
    super.evict(key)
    delete this.#maxAges[key]
  }

  has(key) {
    if (super.has(key)) {
      const maxAge = this.#maxAges[toCacheKey(key)]

      return maxAge && maxAge > Date.now()
    } else {
      return false
    }
  }
}

export const cacheTtl = 10 * 1000
export const prefetchCache = new PrefetchCache()
