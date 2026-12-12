export class FrameFormRefreshes {
  #byRequestId = new Map()
  #latestByFrame = new WeakMap()
  #maxSize

  constructor(maxSize) {
    this.#maxSize = maxSize
  }

  start(frame, url, documentIdentifier) {
    const refresh = { frameId: frame.id, url, documentIdentifier, state: "waitingForRender" }
    this.#latestByFrame.set(frame, refresh)
    return refresh
  }

  register(requestId, refresh) {
    refresh.requestId = requestId
    this.#byRequestId.set(requestId, refresh)
    if (this.#byRequestId.size > this.#maxSize) {
      this.#byRequestId.delete(this.#byRequestId.keys().next().value)
    }
  }

  clearForFrame(frame) {
    this.#latestByFrame.delete(frame)
  }

  receiveRefresh(url, options, documentIdentifier) {
    const refresh = this.#byRequestId.get(options.requestId)
    if (!refresh) return

    const isEligible = refresh.state !== "consumed" && this.#isCurrent(refresh, url, documentIdentifier)
    const shouldRefresh = isEligible && refresh.state === "ready"

    if (shouldRefresh) {
      refresh.state = "consumed"
    } else if (isEligible) {
      refresh.pendingOptions = options
    }

    return shouldRefresh
  }

  frameRendered(refresh) {
    if (refresh.state === "waitingForRender") {
      refresh.state = "ready"
      const { pendingOptions } = refresh
      refresh.pendingOptions = undefined
      return this.#byRequestId.get(refresh.requestId) === refresh ? pendingOptions : undefined
    }
  }

  #isCurrent(refresh, url, documentIdentifier) {
    return (
      url === refresh.url &&
      documentIdentifier === refresh.documentIdentifier &&
      this.#latestByFrame.get(document.getElementById(refresh.frameId)) === refresh
    )
  }
}
