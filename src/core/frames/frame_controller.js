import { FrameElement, FrameLoadingStyle } from "../../elements/frame_element"
import { FetchMethod, FetchRequest } from "../../http/fetch_request"
import { FetchResponse } from "../../http/fetch_response"
import { AppearanceObserver } from "../../observers/appearance_observer"
import {
  clearBusyState,
  dispatch,
  getAttribute,
  parseHTMLDocument,
  markAsBusy,
  uuid,
  getHistoryMethodForAction,
  getVisitAction,
  removeTemporaryElementsFrom,
  replaceElementContents
} from "../../util"
import { FormSubmission, FormSubmissionState } from "../drive/form_submission"
import { Snapshot } from "../snapshot"
import { getAction, expandURL, getRequestURL, locationIsVisitable } from "../url"
import { FormSubmitObserver } from "../../observers/form_submit_observer"
import { FrameView } from "./frame_view"
import { LinkInterceptor } from "./link_interceptor"
import { FormLinkClickObserver } from "../../observers/form_link_click_observer"
import { FrameRenderer } from "./frame_renderer"
import { MorphingFrameRenderer } from "./morphing_frame_renderer"
import { session } from "../index"
import { StreamMessage } from "../streams/stream_message"
import { PageSnapshot } from "../drive/page_snapshot"
import { TurboFrameMissingError } from "../errors"
import { VisitState } from "../drive/visit"

export class FrameController {
  #currentFetchRequest = null
  #fetchRequests = new WeakMap()
  #proposedVisit = null
  #pendingMorphRefresh = false
  #connected = false
  #hasBeenLoaded = false
  #resolveLazyLoadPromise = null
  #ignoredAttributes = new Set()
  #formSubmissions = new Set()
  #formSubmissionContexts = new WeakMap()

  constructor(element) {
    this.element = element
    this.view = new FrameView(this, this.element)
    this.appearanceObserver = new AppearanceObserver(this, this.element)
    this.formLinkClickObserver = new FormLinkClickObserver(this, this.element)
    this.linkInterceptor = new LinkInterceptor(this, this.element)
    this.restorationIdentifier = uuid()
    this.formSubmitObserver = new FormSubmitObserver(this, this.element)
  }

  // Frame delegate

  connect() {
    if (!this.#connected) {
      this.#connected = true
      if (this.loadingStyle == FrameLoadingStyle.lazy) {
        this.#observeLazyLoad()
      } else {
        this.#loadSourceURL()
      }
      this.formLinkClickObserver.start()
      this.linkInterceptor.start()
      this.formSubmitObserver.start()
    }
  }

  disconnect() {
    if (this.#connected) {
      this.#connected = false
      this.#pendingMorphRefresh = false
      this.appearanceObserver.stop()
      this.formLinkClickObserver.stop()
      this.linkInterceptor.stop()
      this.formSubmitObserver.stop()

      if (!this.element.hasAttribute("recurse")) {
        this.#cancelFetchRequest()

        if (!this.element.isConnected) {
          for (const formSubmission of this.#formSubmissions) {
            if (formSubmission.isSafe) formSubmission.stop()
          }
        }
      }
    }
  }

  disabledChanged() {
    if (this.disabled) {
      this.#pendingMorphRefresh = false
      this.#cancelFetchRequest()
    } else if (this.loadingStyle == FrameLoadingStyle.eager) {
      this.#loadSourceURL()
    } else {
      this.#observeLazyLoad()
    }
  }

  sourceURLChanged() {
    if (this.#isIgnoringChangesTo("src")) return

    this.#pendingMorphRefresh = false

    if (!this.sourceURL) {
      this.#resolveLazyLoadPromise = null
      this.#cancelFetchRequest()
    }

    if (this.element.isConnected) {
      this.complete = false
    }

    if (this.loadingStyle == FrameLoadingStyle.eager || this.#hasBeenLoaded) {
      this.#loadSourceURL()
    } else if (!this.#currentFetchRequest) {
      this.#observeLazyLoad()
    }
  }

  sourceURLReloaded() {
    return this.#reload()
  }

  refreshForMorph() {
    if (this.element.shouldReloadWithMorph) {
      const context = this.#fetchRequests.get(this.#currentFetchRequest)

      if (context?.isMorphRefresh) {
        this.#pendingMorphRefresh = true
      } else {
        this.#reload({ isMorphRefresh: true })
      }
    }
  }

  loadingStyleChanged() {
    if (this.loadingStyle == FrameLoadingStyle.lazy) {
      this.#observeLazyLoad()
    } else {
      this.appearanceObserver.stop()
      this.#loadSourceURL()
    }
  }

  async #loadSourceURL(options = {}) {
    if (this.enabled && this.isActive && !this.complete && this.sourceURL) {
      const resolveLazyLoadPromise = this.#resolveLazyLoadPromise
      this.#resolveLazyLoadPromise = null

      const loaded = this.#visit(expandURL(this.sourceURL), options)
      this.element.loaded = loaded
      resolveLazyLoadPromise?.(loaded)
      this.appearanceObserver.stop()
      await loaded
    }
  }

  async loadResponse(fetchResponse, requestURL, { proposedVisit = null, shouldMorphFrame = false, responseHTML } = {}) {
    if (fetchResponse.redirected || (fetchResponse.succeeded && fetchResponse.isHTML)) {
      const responseURL = expandURL(fetchResponse.response.url)
      if (!fetchResponse.redirected && !responseURL.hash && requestURL) {
        responseURL.hash = requestURL.hash
      }
      this.sourceURL = responseURL.href
    }
    if (proposedVisit) proposedVisit.location = expandURL(this.sourceURL || requestURL)

    try {
      responseHTML ??= await fetchResponse.responseHTML
      if (responseHTML) {
        if (proposedVisit) {
          proposedVisit.response = {
            statusCode: fetchResponse.statusCode,
            redirected: fetchResponse.redirected,
            responseHTML
          }
        }
        const document = parseHTMLDocument(responseHTML)
        const pageSnapshot = PageSnapshot.fromDocument(document)

        if (pageSnapshot.isVisitable) {
          return await this.#loadFrameResponse(fetchResponse, document, proposedVisit, shouldMorphFrame)
        } else {
          await this.#handleUnvisitableFrameResponse(fetchResponse)
        }
      }
    } finally {
      if (this.#proposedVisit === proposedVisit) this.#proposedVisit = null
    }
  }

  // Appearance observer delegate

  elementAppearedInViewport(element) {
    if (!this.isActive) return

    if (this.complete) {
      this.#hasBeenLoaded = true
      this.appearanceObserver.stop()
      return
    }

    this.proposeVisitIfNavigatedWithAction(element, getVisitAction(element))
    this.#loadSourceURL()
  }

  // Form link click observer delegate

  willSubmitFormLinkToLocation(link) {
    return this.#shouldInterceptNavigation(link)
  }

  submittedFormLinkToLocation(link, _location, form) {
    const frame = this.#findFrameElement(link)
    if (frame) form.setAttribute("data-turbo-frame", frame.id)
  }

  // Link interceptor delegate

  shouldInterceptLinkClick(element, _location, _event) {
    return this.#shouldInterceptNavigation(element)
  }

  linkClickIntercepted(element, location) {
    this.#navigateFrame(element, location)
  }

  // Form submit observer delegate

  willSubmitForm(element, submitter) {
    return element.closest("turbo-frame") == this.element && this.#shouldInterceptNavigation(element, submitter)
  }

  formSubmitted(element, submitter) {
    const previousSubmission = this.formSubmission
    const previousContext = this.#formSubmissionContexts.get(previousSubmission)
    const previous = previousContext?.proposedVisit ? {
      formSubmission: previousSubmission,
      frame: previousContext.frame,
      proposedVisit: previousContext.proposedVisit
    } : previousContext?.previous
    previousSubmission?.stop()

    this.formSubmission = new FormSubmission(this, element, submitter)

    const { fetchRequest } = this.formSubmission
    const frame = this.#findFrameElement(element, submitter)

    this.#formSubmissionContexts.set(this.formSubmission, {
      frame,
      initialSrc: frame.src,
      initialBody: frame.ownerDocument.body,
      initialLocation: session.location.href,
      previous
    })

    this.prepareRequest(fetchRequest, frame)
    this.#startFormSubmission(this.formSubmission, frame)
  }

  // Fetch request delegate

  prepareRequest(request, frame = this) {
    request.headers["Turbo-Frame"] = frame.id

    if (this.currentNavigationElement?.hasAttribute("data-turbo-stream")) {
      request.acceptResponseType(StreamMessage.contentType)
    }
  }

  requestStarted(request) {
    if (this.#currentFetchRequest === request && !isRequestAborted(request)) {
      session.frameNavigationStarted(this.element)
    }
    markAsBusy(this.element)
  }

  requestPreventedHandlingResponse(request, _response) {
    this.#finishRequest(request)
  }

  async requestSucceededWithResponse(request, response) {
    let responseError

    try {
      await this.loadResponse(response, request.url, this.#fetchRequests.get(request))
    } catch (error) {
      responseError = error
      throw error
    } finally {
      this.#finishRequest(request, responseError)
    }
  }

  async requestFailedWithResponse(request, response) {
    let responseError

    try {
      await this.loadResponse(response, request.url, this.#fetchRequests.get(request))
    } catch (error) {
      responseError = error
      throw error
    } finally {
      this.#finishRequest(request, responseError)
    }
  }

  requestErrored(request, error) {
    console.error(error)
    this.#finishRequest(request)
  }

  requestFinished(request) {
    if (!this.#currentFetchRequest || this.#currentFetchRequest === request) clearBusyState(this.element)
  }

  // Form submission delegate

  formSubmissionWillStart(formSubmission) {
    const context = this.#formSubmissionContexts.get(formSubmission)
    if (context) this.#prepareFormSubmissionVisit(formSubmission, context)
  }

  formSubmissionStarted(formSubmission) {
    const context = this.#formSubmissionContexts.get(formSubmission)
    const frame = context?.frame || this.#findFrameElement(formSubmission.formElement)
    const { fetchRequest } = formSubmission
    if (this.formSubmission === formSubmission && !isRequestAborted(fetchRequest)) {
      if (context && !context.proposedVisit && !formSubmission.isSafe) {
        context.notifyFrameRendered = session.frameNavigationStarted(frame, fetchRequest)
      } else {
        session.frameNavigationStarted(frame)
      }
    }
    markAsBusy(formSubmission.formElement, frame)
  }

  formSubmissionSucceededWithResponse(formSubmission, response) {
    const {
      frame = this.#findFrameElement(formSubmission.formElement, formSubmission.submitter),
      notifyFrameRendered,
      proposedVisit
    } = this.#formSubmissionContexts.get(formSubmission) ?? {}
    const { fetchRequest } = formSubmission

    frame.delegate.#pendingMorphRefresh = false
    frame.delegate.#resolveLazyLoadPromise = null
    const rendering = frame.delegate.loadResponse(response, fetchRequest.url, { proposedVisit })

    if (!formSubmission.isSafe) {
      session.clearCache()
    }

    if (response.redirected && notifyFrameRendered) {
      return notifyAfterFrameRender(rendering, fetchRequest, notifyFrameRendered)
    }
  }

  formSubmissionSucceededWithStreamResponse(_formSubmission, _fetchResponse) {
    session.clearCache()
  }

  formSubmissionFailedWithResponse(formSubmission, fetchResponse) {
    this.#loadFailedFormSubmissionResponse(formSubmission, fetchResponse)
    session.clearCache()
  }

  formSubmissionErrored(formSubmission, error) {
    console.error(error)
  }

  formSubmissionFinished(formSubmission) {
    const frame = this.#formSubmissionContexts.get(formSubmission)?.frame
    clearBusyState(formSubmission.formElement, frame || this.#findFrameElement(formSubmission.formElement))
  }

  // View delegate

  allowsImmediateRender({ element: newFrame }, options) {
    const event = dispatch("turbo:before-frame-render", {
      target: this.element,
      detail: { newFrame, ...options },
      cancelable: true
    })

    const {
      defaultPrevented,
      detail: { render }
    } = event

    if (this.view.renderer && render) {
      this.view.renderer.renderElement = render
    }

    return !defaultPrevented
  }

  viewRenderedSnapshot(_snapshot, _isPreview, _renderMethod) {}

  preloadOnLoadLinksForView(element) {
    session.preloadOnLoadLinksForView(element)
  }

  viewInvalidated() {}

  // Private

  async #loadFailedFormSubmissionResponse(formSubmission, fetchResponse) {
    const { frame: targetFrame, initialSrc } = this.#formSubmissionContexts.get(formSubmission) ?? {}
    let frame = this.element
    let responseHTML

    // Render errors next to the form when possible, and in the frame it targets otherwise.
    // Other failures are often full pages, where the targeted frame is part of the layout.
    if (targetFrame && targetFrame !== frame && fetchResponse.statusCode === 422) {
      // A turbo:submit-end listener can consume the body in the meantime, so read it only once.
      responseHTML = await fetchResponse.responseHTML
      const { body } = parseHTMLDocument(responseHTML || "")
      if (!containsFrame(body, frame) && containsFrameContent(body, targetFrame)) {
        const isCurrent = this.formSubmission === formSubmission && targetFrame.isConnected && targetFrame.src === initialSrc
        if (isCurrent) {
          frame = targetFrame
        } else if (frame.contains(targetFrame)) {
          // Reporting a missing frame would replace this one, including the newer content inside of it.
          return
        }
      }
    }

    frame.delegate.#pendingMorphRefresh = false
    frame.delegate.#resolveLazyLoadPromise = null
    await frame.delegate.loadResponse(fetchResponse, formSubmission.fetchRequest.url, { responseHTML })
  }

  #observeLazyLoad() {
    if (this.isActive) {
      if (
        !this.#resolveLazyLoadPromise && !this.#currentFetchRequest && this.enabled &&
        this.element.isConnected && !this.complete && this.sourceURL
      ) {
        this.element.loaded = new Promise((resolve) => {
          this.#resolveLazyLoadPromise = resolve
        })
      }

      this.appearanceObserver.stop()
      this.appearanceObserver.start()
    }
  }

  #reload({ isMorphRefresh = false } = {}) {
    const { refresh, src } = this.element
    const hadActiveRequest = this.#currentFetchRequest !== null

    this.#pendingMorphRefresh = false
    this.element.removeAttribute("complete")
    this.sourceURL = null
    this.#cancelFetchRequest()
    this.sourceURL = src

    if (this.loadingStyle == FrameLoadingStyle.eager || this.#hasBeenLoaded || (isMorphRefresh && hadActiveRequest)) {
      this.#loadSourceURL({ shouldMorphFrame: refresh === "morph", isMorphRefresh })
    }

    return this.element.loaded
  }

  #cancelFetchRequest() {
    const request = this.#currentFetchRequest
    request?.cancel()

    if (this.#currentFetchRequest === request) {
      this.#currentFetchRequest = null
    }
  }

  #finishRequest(request, responseError) {
    const context = this.#fetchRequests.get(request)
    const isCurrentRequest = this.#currentFetchRequest === request
    const aborted = responseError?.name === "AbortError"
    const shouldRefresh = !aborted && isCurrentRequest && context?.isMorphRefresh && this.#pendingMorphRefresh

    if (isCurrentRequest) {
      this.#currentFetchRequest = null
      this.#pendingMorphRefresh = false
    }

    this.#fetchRequests.delete(request)

    if (context && !aborted) {
      this.#hasBeenLoaded = true
      context.resolve()
    }

    if (shouldRefresh) this.refreshForMorph()
  }

  #prepareFormSubmissionVisit(formSubmission, context) {
    const { formElement, submitter } = formSubmission
    const { frame, initialBody, initialLocation, previous } = context

    if (frame.ownerDocument.body === initialBody && session.location.href === initialLocation) {
      const action = getVisitAction(submitter, formElement, frame)
      const proposedVisit = frame.delegate.#createProposedVisit(frame, action)

      // A reentrant submission can start before the replaced one clears its busy state.
      if (
        proposedVisit && previous?.proposedVisit &&
        previous.formSubmission.state !== FormSubmissionState.stopped &&
        previous.frame === frame &&
        previous.proposedVisit.liveSnapshot.element === initialBody &&
        previous.proposedVisit.originLocation.href === proposedVisit.originLocation.href
      ) {
        proposedVisit.snapshot = previous.proposedVisit.snapshot.clone()
      }

      context.proposedVisit = proposedVisit
    }

    delete context.previous
  }

  async #startFormSubmission(formSubmission, frame) {
    const controller = frame.delegate
    const { abortSignal } = formSubmission.fetchRequest
    const onAbort = () => {
      controller.#formSubmissions.delete(formSubmission)
      // Release snapshots on abort while keeping the target for busy-state cleanup.
      this.#formSubmissionContexts.set(formSubmission, { frame })
    }

    controller.#formSubmissions.add(formSubmission)
    abortSignal.addEventListener("abort", onAbort, { once: true })

    try {
      await formSubmission.start()
    } finally {
      abortSignal.removeEventListener("abort", onAbort)
      controller.#formSubmissions.delete(formSubmission)
      this.#formSubmissionContexts.delete(formSubmission)
    }
  }

  async #loadFrameResponse(fetchResponse, document, proposedVisit, shouldMorphFrame) {
    const newFrameElement = await this.extractForeignFrameElement(document.body)
    const rendererClass = shouldMorphFrame ? MorphingFrameRenderer : FrameRenderer

    if (newFrameElement) {
      const snapshot = new Snapshot(newFrameElement)
      const delegate = {
        willRenderFrame: (currentElement) => {
          if (proposedVisit) proposedVisit.previousFrameElement = currentElement.cloneNode(true)
        }
      }
      const renderer = new rendererClass(delegate, this.view.snapshot, snapshot, false, false)
      if (this.view.renderPromise) await this.view.renderPromise
      this.changeHistory(proposedVisit)

      await this.view.render(renderer)
      this.complete = true
      if (
        proposedVisit?.documentIdentifier &&
        this.element.ownerDocument.body === proposedVisit.liveSnapshot.element &&
        session.history.entryDocumentIdentifier === proposedVisit.documentIdentifier
      ) {
        session.history.adoptDocument(proposedVisit.documentIdentifier)
        session.view.lastRenderedLocation = session.history.location
      }
      if (proposedVisit) {
        this.#prepareSnapshotsForVisit(proposedVisit)
        await this.#cachePromotedVisitIfNeeded(proposedVisit)
      }
      session.frameRendered(fetchResponse, this.element)
      session.frameLoaded(this.element)
      if (proposedVisit) await this.#visitFrameResponse(proposedVisit)
      return true
    } else if (this.#willHandleFrameMissingFromResponse(fetchResponse)) {
      this.#handleFrameMissingFromResponse(fetchResponse)
    }
  }

  async #visit(url, { shouldMorphFrame = false, isMorphRefresh = false } = {}) {
    const request = new FetchRequest(this, FetchMethod.get, url, new URLSearchParams(), this.element)

    this.#cancelFetchRequest()
    this.#currentFetchRequest = request

    return new Promise((resolve) => {
      this.#fetchRequests.set(request, {
        proposedVisit: this.#proposedVisit,
        shouldMorphFrame,
        isMorphRefresh,
        resolve
      })
      this.#proposedVisit = null
      request.perform()
    })
  }

  #navigateFrame(element, url, submitter) {
    const frame = this.#findFrameElement(element, submitter)

    frame.delegate.proposeVisitIfNavigatedWithAction(frame, getVisitAction(submitter, element, frame))

    this.#withCurrentNavigationElement(element, () => {
      frame.src = url
    })
  }

  proposeVisitIfNavigatedWithAction(frame, action = null) {
    this.#proposedVisit = this.#createProposedVisit(frame, action)
    return this.#proposedVisit
  }

  changeHistory(proposedVisit) {
    if (proposedVisit) {
      const pageVisit = this.#pageVisitInProgress()
      proposedVisit.shouldCacheSnapshot &&= pageVisit?.shouldCacheSnapshot !== false

      if (document.body === proposedVisit.liveSnapshot.element && !pageVisit?.historyChanged) {
        const method = getHistoryMethodForAction(proposedVisit.action)
        session.history.update(method, proposedVisit.location, proposedVisit.restorationIdentifier)
        proposedVisit.documentIdentifier = session.history.entryDocumentIdentifier
        proposedVisit.historyChanged = true
        if (pageVisit) session.view.lastRenderedLocation = proposedVisit.location
      }
    }
  }

  #createProposedVisit(frame, action) {
    if (action && frame.ownerDocument.body.contains(frame)) {
      const liveSnapshot = PageSnapshot.fromElement(frame)
      const pageVisit = this.#pageVisitInProgress()
      return {
        action,
        liveSnapshot,
        snapshot: liveSnapshot.clone(),
        originLocation: expandURL(pageVisit?.historyChanged ? session.view.lastRenderedLocation : session.location),
        restorationIdentifier: this.restorationIdentifier,
        shouldCacheSnapshot: pageVisit?.shouldCacheSnapshot !== false
      }
    }

    return null
  }

  #pageVisitInProgress() {
    const visit = session.navigator.currentVisit
    if (visit?.state === VisitState.started && visit.willRender) return visit
  }

  #prepareSnapshotsForVisit(proposedVisit) {
    const frameSelector = `#${CSS.escape(this.id)}`
    const cachedFrame = proposedVisit.snapshot.element.querySelector(frameSelector)
    if (cachedFrame && proposedVisit.previousFrameElement) {
      replaceElementContents(cachedFrame, proposedVisit.previousFrameElement)
    }
    delete proposedVisit.previousFrameElement

    proposedVisit.advancedSnapshot = proposedVisit.liveSnapshot.clone()
    if (!proposedVisit.liveSnapshot.element.contains(this.element)) {
      // A permanent frame can move to another page while rendering. Clone it
      // with the same form-state rules as the rest of the cached snapshot.
      const { documentElement, headSnapshot } = proposedVisit.liveSnapshot
      const frameSnapshot = new PageSnapshot(documentElement, this.element, headSnapshot).clone()
      const advancedFrame = proposedVisit.advancedSnapshot.element.querySelector(frameSelector)
      advancedFrame?.replaceWith(frameSnapshot.element)
    }
  }

  #shouldVisitFrameResponse(proposedVisit, pageVisit) {
    return (
      !pageVisit &&
      document.body === proposedVisit.liveSnapshot.element &&
      session.location.href === proposedVisit.location.href &&
      this.sourceURL === proposedVisit.location.href
    )
  }

  async #cachePromotedVisitIfNeeded(proposedVisit) {
    const pageVisit = this.#pageVisitInProgress()
    proposedVisit.shouldCacheSnapshot &&= pageVisit?.shouldCacheSnapshot !== false
    const ownsPage = document.body === proposedVisit.liveSnapshot.element
    const ownsHistory = session.location.href === proposedVisit.location.href

    if (ownsPage && ownsHistory) session.view.lastRenderedLocation = proposedVisit.location

    if (proposedVisit.shouldCacheSnapshot) {
      await this.#cachePromotedSnapshot(proposedVisit.snapshot, proposedVisit.originLocation)
      const currentPageVisit = this.#pageVisitInProgress()
      proposedVisit.shouldCacheSnapshot &&= currentPageVisit?.shouldCacheSnapshot !== false

      if (
        proposedVisit.shouldCacheSnapshot && proposedVisit.historyChanged &&
        !this.#shouldVisitFrameResponse(proposedVisit, currentPageVisit)
      ) {
        await this.#cachePromotedSnapshot(proposedVisit.advancedSnapshot, proposedVisit.location)
      }
    }
  }

  #cachePromotedSnapshot(snapshot, location) {
    removeTemporaryElementsFrom(snapshot.element)
    return session.view.cacheSnapshotAtLocation(snapshot, location)
  }

  async #visitFrameResponse(proposedVisit) {
    const pageVisit = this.#pageVisitInProgress()
    if (!this.#shouldVisitFrameResponse(proposedVisit, pageVisit)) {
      await this.#cachePromotedVisitIfNeeded(proposedVisit)
      return
    }

    // The origin snapshot is already cached under its own URL.
    session.visit(proposedVisit.location, {
      action: proposedVisit.action,
      referrer: proposedVisit.originLocation,
      response: proposedVisit.response,
      willRender: false,
      updateHistory: false,
      restorationIdentifier: proposedVisit.restorationIdentifier,
      shouldCacheSnapshot: false
    })
  }

  async #handleUnvisitableFrameResponse(fetchResponse) {
    console.warn(
      `The response (${fetchResponse.statusCode}) from <turbo-frame id="${this.element.id}"> is performing a full page visit due to turbo-visit-control.`
    )

    await this.#visitResponse(fetchResponse.response)
  }

  #willHandleFrameMissingFromResponse(fetchResponse) {
    this.element.setAttribute("complete", "")

    const response = fetchResponse.response
    const visit = async (url, options) => {
      if (url instanceof Response) {
        this.#visitResponse(url)
      } else {
        session.visit(url, options)
      }
    }

    const event = dispatch("turbo:frame-missing", {
      target: this.element,
      detail: { response, visit },
      cancelable: true
    })

    return !event.defaultPrevented
  }

  #handleFrameMissingFromResponse(fetchResponse) {
    this.view.missing()
    this.#throwFrameMissingError(fetchResponse)
  }

  #throwFrameMissingError(fetchResponse) {
    const message = `The response (${fetchResponse.statusCode}) did not contain the expected <turbo-frame id="${this.element.id}"> and will be ignored. To perform a full page visit instead, set turbo-visit-control to reload.`
    throw new TurboFrameMissingError(message)
  }

  async #visitResponse(response) {
    const wrapped = new FetchResponse(response)
    const responseHTML = await wrapped.responseHTML
    const { location, redirected, statusCode } = wrapped

    return session.visit(location, { response: { redirected, statusCode, responseHTML } })
  }

  #findFrameElement(element, submitter) {
    const id = getAttribute("data-turbo-frame", submitter, element) || this.element.getAttribute("target")
    const target = this.#getFrameElementById(id)

    return target instanceof FrameElement ? target : this.element
  }

  async extractForeignFrameElement(container) {
    let element
    const id = CSS.escape(this.id)

    try {
      element = activateElement(container.querySelector(`turbo-frame#${id}`), this.sourceURL)
      if (element) {
        return element
      }

      element = activateElement(container.querySelector(`turbo-frame[src][recurse~=${id}]`), this.sourceURL)
      if (element) {
        await element.loaded
        return await this.extractForeignFrameElement(element)
      }
    } catch (error) {
      console.error(error)
      return new FrameElement()
    }

    return null
  }

  #formActionIsVisitable(form, submitter) {
    const action = getAction(form, submitter)

    return locationIsVisitable(expandURL(action), this.rootLocation)
  }

  #shouldInterceptNavigation(element, submitter) {
    const id = getAttribute("data-turbo-frame", submitter, element) || this.element.getAttribute("target")

    if (element instanceof HTMLFormElement && !this.#formActionIsVisitable(element, submitter)) {
      return false
    }

    if (!this.enabled || id == "_top") {
      return false
    }

    if (id) {
      const frameElement = this.#getFrameElementById(id)
      if (frameElement) {
        return !frameElement.disabled
      } else if (id == "_parent") {
        return false
      }
    }

    if (!session.elementIsNavigatable(element)) {
      return false
    }

    if (submitter && !session.submitterIsNavigatable(submitter)) {
      return false
    }

    return true
  }

  // Computed properties

  get id() {
    return this.element.id
  }

  get disabled() {
    return this.element.disabled
  }

  get enabled() {
    return !this.disabled
  }

  get sourceURL() {
    if (this.element.src) {
      return this.element.src
    }
  }

  set sourceURL(sourceURL) {
    this.#ignoringChangesToAttribute("src", () => {
      this.element.src = sourceURL ?? null
    })
  }

  get loadingStyle() {
    return this.element.loading
  }

  get isLoading() {
    return this.formSubmission !== undefined || this.#currentFetchRequest !== null
  }

  get complete() {
    return this.element.hasAttribute("complete")
  }

  set complete(value) {
    if (value) {
      this.element.setAttribute("complete", "")
    } else {
      this.element.removeAttribute("complete")
    }
  }

  get isActive() {
    return this.element.isActive && this.#connected
  }

  get rootLocation() {
    const meta = this.element.ownerDocument.querySelector(`meta[name="turbo-root"]`)
    const root = meta?.content ?? "/"
    return expandURL(root)
  }

  #isIgnoringChangesTo(attributeName) {
    return this.#ignoredAttributes.has(attributeName)
  }

  #ignoringChangesToAttribute(attributeName, callback) {
    this.#ignoredAttributes.add(attributeName)
    callback()
    this.#ignoredAttributes.delete(attributeName)
  }

  #withCurrentNavigationElement(element, callback) {
    this.currentNavigationElement = element
    callback()
    delete this.currentNavigationElement
  }

  #getFrameElementById(id) {
    if (id != null) {
      const element = id === "_parent" ?
        this.element.parentElement.closest("turbo-frame") :
        document.getElementById(id)
      if (element instanceof FrameElement) {
        return element
      }
    }
  }
}

function activateElement(element, currentURL) {
  if (element) {
    const src = element.getAttribute("src")
    if (src != null && currentURL != null && getRequestURL(expandURL(src)) == getRequestURL(expandURL(currentURL))) {
      throw new Error(`Matching <turbo-frame id="${element.id}"> element has a source URL which references itself`)
    }
    if (element.ownerDocument !== document) {
      element = document.importNode(element, true)
    }

    if (element instanceof FrameElement) {
      element.connectedCallback()
      element.disconnectedCallback()
      return element
    }
  }
}

function containsFrame(container, { id }) {
  id = CSS.escape(id)
  return container.querySelector(`turbo-frame[id="${id}"], turbo-frame[src][recurse~="${id}"]`) != null
}

// An empty frame, such as a modal placeholder in a layout, or one that loads its content has no error to show.
function containsFrameContent(container, { id }) {
  const frame = container.querySelector(`turbo-frame[id="${CSS.escape(id)}"]:not([src])`)
  return frame != null && (frame.childElementCount > 0 || frame.textContent.trim() != "")
}

function isRequestAborted(request) {
  return request.abortSignal.aborted || request.fetchOptions.signal?.aborted === true
}

async function notifyAfterFrameRender(rendering, request, notifyFrameRendered) {
  const didRender = await rendering
  if (didRender && !isRequestAborted(request)) {
    notifyFrameRendered()
  }
}
