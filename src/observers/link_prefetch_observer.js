import { expandURL, getLocationForLink, toCacheKey } from "../core/url"
import {
  dispatch,
  getMetaContent,
  findClosestRecursively,
  findLinkFromClickTarget,
  getLinkHrefString
} from "../util"

import { FetchMethod, FetchRequest } from "../http/fetch_request"
import { prefetchCache, cacheTtl } from "../core/drive/prefetch_cache"

export class LinkPrefetchObserver {
  started = false
  #prefetchedLink = null
  #pendingFetchRequests = new Map()

  constructor(delegate, eventTarget) {
    this.delegate = delegate
    this.eventTarget = eventTarget
  }

  start() {
    if (this.started) return

    if (this.eventTarget.readyState === "loading") {
      this.eventTarget.addEventListener("DOMContentLoaded", this.#enable, { once: true })
    } else {
      this.#enable()
    }
  }

  stop() {
    if (!this.started) return

    this.eventTarget.removeEventListener("mouseenter", this.#tryToPrefetchRequest, {
      capture: true,
      passive: true
    })
    this.eventTarget.removeEventListener("mouseleave", this.#cancelRequestIfObsolete, {
      capture: true,
      passive: true
    })
    this.eventTarget.removeEventListener("mousedown", this.#tryToPrefetchRequestOnPress, {
      capture: true,
      passive: true
    })

    this.eventTarget.removeEventListener("turbo:before-fetch-request", this.#tryToUsePrefetchedRequest, true)
    this.eventTarget.removeEventListener("turbo:visit", this.#cancelPendingFetchRequests, true)
    this.#cancelPrefetchRequest()
    for (const fetchRequest of this.#pendingFetchRequests.keys()) {
      fetchRequest.cancel()
    }
    this.#pendingFetchRequests.clear()
    this.started = false
  }

  #enable = () => {
    this.eventTarget.addEventListener("mouseenter", this.#tryToPrefetchRequest, {
      capture: true,
      passive: true
    })
    this.eventTarget.addEventListener("mouseleave", this.#cancelRequestIfObsolete, {
      capture: true,
      passive: true
    })
    this.eventTarget.addEventListener("mousedown", this.#tryToPrefetchRequestOnPress, {
      capture: true,
      passive: true
    })

    this.eventTarget.addEventListener("turbo:before-fetch-request", this.#tryToUsePrefetchedRequest, true)
    this.eventTarget.addEventListener("turbo:visit", this.#cancelPendingFetchRequests, true)
    this.started = true
  }

  #tryToPrefetchRequest = (event) => {
    const target = event.target
    const isLink = target.matches && target.matches("a[href]:not([download])")

    if (isLink && prefetchTrigger(target) === "hover") this.#prefetch(target, { priority: "low" })
  }

  // A mouse press almost always ends in a click, so the request starts without the prefetch delay.
  // Touch screens send mousedown only for a tap, right before its click, so a scroll never prefetches.
  #tryToPrefetchRequestOnPress = (event) => {
    const target = (event.composedPath && event.composedPath()[0]) || event.target
    if (!isPlainPrimaryPress(event) || target.isContentEditable) return

    const link = findLinkFromClickTarget(target)
    if (link && prefetchTrigger(link) === "press") this.#prefetch(link, { delay: 0 })
  }

  #prefetch(link, { delay, priority }) {
    if (getMetaContent("turbo-prefetch") === "false") return
    if (!this.#isPrefetchable(link)) return

    const location = getLocationForLink(link)

    if (this.delegate.canPrefetchRequestToLocation(link, location)) {
      this.#prefetchedLink = link

      const fetchRequest = new FetchRequest(
        this,
        FetchMethod.get,
        location,
        new URLSearchParams(),
        link
      )

      if (priority) fetchRequest.fetchOptions.priority = priority

      prefetchCache.putLater(fetchRequest.url, fetchRequest, this.#cacheTtl, delay)
    }
  }

  #cancelPendingFetchRequests = (event) => {
    const key = toCacheKey(expandURL(event.detail.url))

    for (const [fetchRequest, location] of this.#pendingFetchRequests) {
      if (toCacheKey(location) !== key) {
        fetchRequest.cancel()
        this.#pendingFetchRequests.delete(fetchRequest)
      }
    }
  }

  #cancelRequestIfObsolete = (event) => {
    if (event.target === this.#prefetchedLink) this.#cancelPrefetchRequest()
  }

  #cancelPrefetchRequest = () => {
    prefetchCache.clear()
    this.#prefetchedLink = null
  }

  #tryToUsePrefetchedRequest = (event) => {
    if (event.target.tagName !== "FORM" && event.detail.fetchOptions.method === "GET") {
      this.#usePrefetchedRequest(event.detail)
      prefetchCache.clear()
    }
  }

  // Fetch request delegate

  prepareRequest(request) {
    this.#trackPendingFetchRequest(request)

    const link = request.target

    request.headers["X-Sec-Purpose"] = "prefetch"

    const turboFrame = link.closest("turbo-frame")
    let turboFrameTarget = link.getAttribute("data-turbo-frame") || turboFrame?.getAttribute("target") || turboFrame?.id

    if (turboFrameTarget === "_self") {
      turboFrameTarget = turboFrame?.id
    }

    if (turboFrameTarget && turboFrameTarget !== "_top") {
      request.headers["Turbo-Frame"] = turboFrameTarget
    }
  }

  requestSucceededWithResponse() {}

  requestStarted(fetchRequest) {}

  requestErrored(fetchRequest) {}

  requestFinished(fetchRequest) {
    this.#pendingFetchRequests.delete(fetchRequest)
  }

  requestPreventedHandlingResponse(fetchRequest, fetchResponse) {}

  requestFailedWithResponse(fetchRequest, fetchResponse) {}

  get #cacheTtl() {
    return Number(getMetaContent("turbo-prefetch-cache-time")) || cacheTtl
  }

  #trackPendingFetchRequest(fetchRequest) {
    const key = toCacheKey(fetchRequest.url)

    for (const [pendingFetchRequest, location] of this.#pendingFetchRequests) {
      if (toCacheKey(location) === key) {
        pendingFetchRequest.cancel()
        this.#pendingFetchRequests.delete(pendingFetchRequest)
      }
    }

    this.#pendingFetchRequests.set(fetchRequest, fetchRequest.url)
  }

  #usePrefetchedRequest(detail) {
    const cached = prefetchCache.get(detail.url)

    if (cached && !cached.abortSignal.aborted) {
      // Once adopted, the request must not be canceled by this observer.
      this.#pendingFetchRequests.delete(cached)
      detail.fetchRequest = cached
    }
  }

  #isPrefetchable(link) {
    const href = link.getAttribute("href")

    if (!href) return false

    if (unfetchableLink(link)) return false
    if (linkToTheSamePage(link)) return false
    if (linkOptsOut(link)) return false
    if (nonSafeLink(link)) return false
    if (eventPrevented(link)) return false

    return true
  }
}

const prefetchTrigger = (link) => {
  const element = findClosestRecursively(link, '[data-turbo-prefetch="hover"], [data-turbo-prefetch="press"]')
  return element ? element.getAttribute("data-turbo-prefetch") : "hover"
}

const isPlainPrimaryPress = (event) => {
  return event.button === 0 && !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
}

const unfetchableLink = (link) => {
  const target = link.getAttribute("target")

  return (
    link.origin !== document.location.origin ||
    !["http:", "https:"].includes(link.protocol) ||
    (target && target !== "_self")
  )
}

const linkToTheSamePage = (link) => {
  return (link.pathname + link.search === document.location.pathname + document.location.search) || getLinkHrefString(link).startsWith("#")
}

const linkOptsOut = (link) => {
  if (link.getAttribute("data-turbo-prefetch") === "false") return true
  if (link.getAttribute("data-turbo") === "false") return true

  const turboPrefetchParent = findClosestRecursively(link, "[data-turbo-prefetch]")
  if (turboPrefetchParent && turboPrefetchParent.getAttribute("data-turbo-prefetch") === "false") return true

  return false
}

const nonSafeLink = (link) => {
  const turboMethod = link.getAttribute("data-turbo-method")
  if (turboMethod && turboMethod.toLowerCase() !== "get") return true

  if (isUJS(link)) return true
  if (link.hasAttribute("data-turbo-confirm")) return true
  if (link.hasAttribute("data-turbo-stream")) return true

  return false
}

const isUJS = (link) => {
  return link.hasAttribute("data-remote") || link.hasAttribute("data-behavior") || link.hasAttribute("data-confirm") || link.hasAttribute("data-method")
}

const eventPrevented = (link) => {
  const event = dispatch("turbo:before-prefetch", { target: link, cancelable: true })
  return event.defaultPrevented
}
