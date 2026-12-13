import { FetchMethod, FetchRequest } from "../../http/fetch_request"
import { getAnchor, locationIsVisitable } from "../url"
import { PageSnapshot } from "./page_snapshot"
import { getHistoryMethodForAction, removeTemporaryElementsFrom, uuid } from "../../util"
import { StreamMessage } from "../streams/stream_message"
import { ViewTransitioner } from "./view_transitioner"

const defaultOptions = {
  action: "advance",
  historyChanged: false,
  visitCachedSnapshot: () => {},
  willRender: true,
  updateHistory: true,
  shouldCacheSnapshot: true,
  acceptsStreamResponse: false,
  refresh: undefined,
  scroll: undefined
}

const redirectedFromTiming = Symbol()

export const TimingMetric = {
  visitStart: "visitStart",
  requestStart: "requestStart",
  requestEnd: "requestEnd",
  visitEnd: "visitEnd"
}

export const VisitState = {
  initialized: "initialized",
  started: "started",
  canceled: "canceled",
  failed: "failed",
  completed: "completed"
}

export const SystemStatusCode = {
  networkFailure: 0,
  timeoutFailure: -1,
  contentTypeMismatch: -2
}

export const Direction = {
  advance: "forward",
  restore: "back",
  replace: "none"
}

export class Visit {
  #documentIdentifier
  #previewAnchorPosition
  #redirectedFromTiming

  static getPageLoadTimingMetrics(visit) {
    return visit.#redirectedFromTiming ? { ...visit.#redirectedFromTiming } : visit.getTimingMetrics()
  }

  identifier = uuid() // Required by turbo-ios
  timingMetrics = {}

  followedRedirect = false
  historyChanged = false
  scrolled = false
  shouldCacheSnapshot = true
  acceptsStreamResponse = false
  snapshotCached = false
  state = VisitState.initialized
  viewTransitioner = new ViewTransitioner()

  constructor(delegate, location, restorationIdentifier, options = {}) {
    this.delegate = delegate
    this.location = location
    this.restorationIdentifier = restorationIdentifier || uuid()

    const {
      action,
      historyChanged,
      referrer,
      snapshot,
      snapshotHTML,
      response,
      visitCachedSnapshot,
      willRender,
      updateHistory,
      shouldCacheSnapshot,
      acceptsStreamResponse,
      direction,
      refresh,
      scroll
    } = {
      ...defaultOptions,
      ...options
    }
    this.action = action
    this.historyChanged = historyChanged
    this.referrer = referrer
    this.snapshot = snapshot
    this.snapshotHTML = snapshotHTML
    this.response = response
    this.willRender = willRender
    this.isPageRefresh = this.view.isPageRefresh(this)
    if (
      action === "restore" && historyChanged &&
      this.restorationIdentifier === this.history.restorationIdentifier
    ) {
      this.#documentIdentifier = this.history.entryDocumentIdentifier || uuid()
    } else if (!willRender) {
      this.#documentIdentifier = this.history.entryDocumentIdentifier || this.history.renderedDocumentIdentifier
    } else if (this.isPageRefresh && this.location.href === this.referrer?.href) {
      this.#documentIdentifier = this.history.renderedDocumentIdentifier
    } else {
      this.#documentIdentifier = uuid()
    }
    this.visitCachedSnapshot = visitCachedSnapshot
    this.updateHistory = updateHistory
    this.scrolled = !willRender
    this.shouldCacheSnapshot = shouldCacheSnapshot
    this.acceptsStreamResponse = acceptsStreamResponse
    this.direction = direction || Direction[action]
    this.refresh = refresh
    this.scroll = scroll
    this.#redirectedFromTiming = options[redirectedFromTiming]
  }

  get adapter() {
    return this.delegate.adapter
  }

  get view() {
    return this.delegate.view
  }

  get history() {
    return this.delegate.history
  }

  get restorationData() {
    return this.history.getRestorationDataForIdentifier(this.restorationIdentifier)
  }

  start() {
    if (this.state == VisitState.initialized) {
      this.recordTimingMetric(TimingMetric.visitStart)
      this.state = VisitState.started
      this.adapter.visitStarted(this)
      this.delegate.visitStarted(this)
    }
  }

  cancel() {
    if (this.state == VisitState.started) {
      if (this.request) {
        this.request.cancel()
      }
      this.cancelRender()
      this.state = VisitState.canceled
    }
  }

  complete() {
    if (this.state == VisitState.started) {
      this.recordTimingMetric(TimingMetric.visitEnd)
      this.adapter.visitCompleted(this)
      this.state = VisitState.completed
      this.followRedirect()

      if (!this.followedRedirect) {
        this.delegate.visitCompleted(this)
      }
    }
  }

  fail() {
    if (this.state == VisitState.started) {
      this.state = VisitState.failed
      this.adapter.visitFailed(this)
      this.delegate.visitCompleted(this)
    }
  }

  changeHistory() {
    if (!this.historyChanged && this.updateHistory) {
      const actionForHistory = this.location.href === this.referrer?.href ? "replace" : this.action
      const method = getHistoryMethodForAction(actionForHistory)
      this.history.update(method, this.#locationForHistory, this.restorationIdentifier, { documentIdentifier: this.#documentIdentifier })
      this.historyChanged = true
    }
  }

  recordDocument() {
    if (this.willRender || this.history.entryDocumentIdentifier === this.#documentIdentifier) {
      this.history.adoptDocument(this.#documentIdentifier)
    }
  }

  issueRequest() {
    if (this.hasPreloadedResponse()) {
      this.simulateRequest()
    } else if (this.shouldIssueRequest() && !this.request) {
      this.request = new FetchRequest(this, FetchMethod.get, this.location)
      this.request.perform()
    }
  }

  simulateRequest() {
    if (this.response) {
      this.startRequest()
      this.recordResponse()
      this.finishRequest()
    }
  }

  startRequest() {
    this.recordTimingMetric(TimingMetric.requestStart)
    this.adapter.visitRequestStarted(this)
  }

  recordResponse(response = this.response) {
    this.response = response
    if (response) {
      const { statusCode } = response
      if (isSuccessful(statusCode)) {
        this.adapter.visitRequestCompleted(this)
      } else {
        this.adapter.visitRequestFailedWithStatusCode(this, statusCode)
      }
    }
  }

  finishRequest() {
    this.recordTimingMetric(TimingMetric.requestEnd)
    this.adapter.visitRequestFinished(this)
  }

  loadResponse() {
    if (this.response) {
      const { statusCode, responseHTML } = this.response
      this.render(async () => {
        if (this.shouldCacheSnapshot) this.cacheSnapshot()
        if (this.view.renderPromise) await this.view.renderPromise

        if (isSuccessful(statusCode) && responseHTML != null) {
          const snapshot = PageSnapshot.fromHTMLString(responseHTML)
          await this.renderPageSnapshot(snapshot, false)

          this.adapter.visitRendered(this)
          this.complete()
        } else {
          await this.view.renderError(PageSnapshot.fromHTMLString(responseHTML), this)
          this.performScroll()
          this.adapter.visitRendered(this)
          this.fail()
        }
      })
    }
  }

  getCachedSnapshot() {
    const snapshot = this.view.getCachedSnapshotForLocation(this.location) || this.getPreloadedSnapshot()

    if (snapshot && (!getAnchor(this.location) || snapshot.hasAnchor(getAnchor(this.location)))) {
      if (this.action == "restore" || snapshot.isPreviewable) {
        return snapshot
      }
    }
  }

  getPreloadedSnapshot() {
    if (this.snapshotHTML) {
      return PageSnapshot.fromHTMLString(this.snapshotHTML)
    }
  }

  hasCachedSnapshot() {
    return this.getCachedSnapshot() != null
  }

  loadCachedSnapshot() {
    const snapshot = this.getCachedSnapshot()
    if (snapshot) {
      const isPreview = this.shouldIssueRequest()
      this.render(async () => {
        if (this.shouldCacheSnapshot) this.cacheSnapshot()
        if (this.isPageRefresh) {
          this.adapter.visitRendered(this)
        } else {
          if (this.view.renderPromise) await this.view.renderPromise

          await this.renderPageSnapshot(snapshot, isPreview)

          this.adapter.visitRendered(this)
          if (!isPreview) {
            this.complete()
          }
        }
      })
    }
  }

  followRedirect() {
    if (this.redirectedToLocation && !this.followedRedirect && this.response?.redirected && !this.view.forceReloaded) {
      this.adapter.visitProposedToLocation(this.redirectedToLocation, {
        action: "replace",
        response: this.response,
        shouldCacheSnapshot: false,
        willRender: false,
        [redirectedFromTiming]: this.getTimingMetrics()
      })
      this.followedRedirect = true
    }
  }

  // Fetch request delegate

  prepareRequest(request) {
    if (this.acceptsStreamResponse) {
      request.acceptResponseType(StreamMessage.contentType)
    }
  }

  requestStarted() {
    this.startRequest()
  }

  requestPreventedHandlingResponse(_request, _response) {}

  async requestSucceededWithResponse(request, response) {
    let responseHTML
    try {
      responseHTML = await response.responseHTML
    } catch (error) {
      return this.#responseBodyErrored(request, error)
    }
    const { redirected, statusCode } = response
    if (responseHTML == undefined) {
      this.recordResponse({
        statusCode: SystemStatusCode.contentTypeMismatch,
        redirected
      })
    } else {
      this.redirectedToLocation = response.redirected ? response.location : undefined
      this.recordResponse({ statusCode: statusCode, responseHTML, redirected })
    }
  }

  async requestFailedWithResponse(request, response) {
    let responseHTML
    try {
      responseHTML = await response.responseHTML
    } catch (error) {
      return this.#responseBodyErrored(request, error)
    }
    const { redirected, statusCode } = response
    if (responseHTML == undefined) {
      this.recordResponse({
        statusCode: SystemStatusCode.contentTypeMismatch,
        redirected
      })
    } else {
      this.recordResponse({ statusCode: statusCode, responseHTML, redirected })
    }
  }

  requestErrored(_request, _error) {
    this.recordResponse({
      statusCode: SystemStatusCode.networkFailure,
      redirected: false
    })
  }

  requestFinished() {
    this.finishRequest()
  }

  #responseBodyErrored(request, error) {
    if (!request.abortSignal.aborted) this.requestErrored(request, error)
  }

  // Scrolling

  performScroll() {
    if (!this.scrolled && !this.view.forceReloaded && !this.view.shouldPreserveScrollPosition(this)) {
      if (this.action == "restore") {
        this.scrollToRestoredPosition() || this.scrollToAnchor() || this.view.scrollToTop()
      } else {
        this.scrollToAnchor() || this.view.scrollToTop()
      }

      this.scrolled = true
    }
  }

  scrollToRestoredPosition() {
    const { scrollPosition } = this.restorationData
    if (scrollPosition) {
      this.view.scrollToPosition(scrollPosition)
      return true
    }
  }

  scrollToAnchor() {
    const anchor = getAnchor(this.location)
    if (anchor != null) {
      this.view.scrollToAnchor(anchor)
      return true
    }
  }

  // Instrumentation

  recordTimingMetric(metric) {
    this.timingMetrics[metric] = new Date().getTime()
  }

  getTimingMetrics() {
    return { ...this.timingMetrics }
  }

  // Private

  get #locationForHistory() {
    const { redirectedToLocation } = this
    if (redirectedToLocation && locationIsVisitable(redirectedToLocation, this.view.snapshot.rootLocation)) {
      return redirectedToLocation
    } else {
      return this.location
    }
  }

  hasPreloadedResponse() {
    return typeof this.response == "object"
  }

  shouldIssueRequest() {
    if (this.action == "restore") {
      return !this.hasCachedSnapshot()
    } else {
      return this.willRender
    }
  }

  cacheSnapshot() {
    if (!this.snapshotCached) {
      // Cache notifications prepare the live document. They cannot affect a supplied
      // snapshot and would instead mutate the page that remains visible.
      const shouldNotifyApplication = !this.snapshot
      this.view.cacheSnapshot(this.snapshot, shouldNotifyApplication).then((snapshot) => {
        if (snapshot) {
          this.visitCachedSnapshot(snapshot)

          // The callback can restore temporary elements with the previous frame contents,
          // so remove them only after the cached snapshot has been prepared.
          removeTemporaryElementsFrom(snapshot.element)
        }
      })
      this.snapshotCached = true
    }
  }

  async render(callback) {
    this.cancelRender()
    await new Promise((resolve) => {
      this.frame =
        document.visibilityState === "hidden" ? setTimeout(() => resolve(), 0) : requestAnimationFrame(() => resolve())
    })
    await callback()
    delete this.frame
  }

  async renderPageSnapshot(snapshot, isPreview) {
    const shouldTransition = this.willRender && !this.refresh && this.view.shouldTransitionTo(snapshot)

    await this.viewTransitioner.renderChange(shouldTransition, async () => {
      const position = this.#previewAnchorPosition
      if (position && position.x === window.scrollX && position.y === window.scrollY) {
        this.scrolled = false
      }

      await this.view.renderPage(snapshot, isPreview, this.willRender, this)
      this.performScroll()

      if (isPreview && this.willRender && this.scrolled && getAnchor(this.location)) {
        this.#previewAnchorPosition = { x: window.scrollX, y: window.scrollY }
      }
    })
  }

  cancelRender() {
    if (this.frame) {
      cancelAnimationFrame(this.frame)
      delete this.frame
    }
  }
}

function isSuccessful(statusCode) {
  return statusCode >= 200 && statusCode < 300
}
