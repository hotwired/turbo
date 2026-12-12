import { getVisitAction } from "../../util"
import { FormSubmission, FormSubmissionState } from "./form_submission"
import { expandURL } from "../url"
import { Visit } from "./visit"
import { PageSnapshot } from "./page_snapshot"
import { takeResponseHTML } from "./response_html"
import { ViewTransitioner } from "./view_transitioner"

export class Navigator {
  constructor(delegate) {
    this.delegate = delegate
  }

  proposeVisit(location, options = {}) {
    if (this.delegate.allowsVisitingLocationWithAction(location, options.action)) {
      this.delegate.visitProposedToLocation(location, options)
    }
  }

  startVisit(locatable, restorationIdentifier, options = {}) {
    this.stop()
    this.currentVisit = new Visit(this, expandURL(locatable), restorationIdentifier, {
      referrer: this.location,
      ...options
    })
    this.currentVisit.start()
  }

  submitForm(form, submitter) {
    this.stop()
    this.formSubmission = new FormSubmission(this, form, submitter, true)

    this.formSubmission.start()
  }

  stop() {
    if (this.formSubmission) {
      this.formSubmission.stop()
      delete this.formSubmission
    }

    if (this.currentVisit) {
      this.currentVisit.cancel()
      delete this.currentVisit
    }
  }

  get adapter() {
    return this.delegate.adapter
  }

  get view() {
    return this.delegate.view
  }

  get rootLocation() {
    return this.view.snapshot.rootLocation
  }

  get history() {
    return this.delegate.history
  }

  get isFormSubmissionInFlight() {
    const state = this.formSubmission?.state
    const { requesting, waiting, receiving } = FormSubmissionState
    return state === requesting || state === waiting || state === receiving
  }

  // Form submission delegate

  formSubmissionStarted(formSubmission) {
    // Not all adapters implement formSubmissionStarted
    if (typeof this.adapter.formSubmissionStarted === "function") {
      this.adapter.formSubmissionStarted(formSubmission)
    }
  }

  async formSubmissionSucceededWithResponse(formSubmission, fetchResponse, responseHTML) {
    const preparedHTML = takeResponseHTML(fetchResponse)
    if (formSubmission == this.formSubmission) {
      responseHTML = await (responseHTML ?? preparedHTML ?? fetchResponse.responseHTML)
      if (formSubmission != this.formSubmission) return
      if (responseHTML) {
        const shouldCacheSnapshot = formSubmission.isSafe
        if (!shouldCacheSnapshot) {
          this.view.clearSnapshotCache()
        }

        const { statusCode, redirected } = fetchResponse
        const action = this.#getActionForFormSubmission(formSubmission, fetchResponse)
        const visitOptions = {
          action,
          shouldCacheSnapshot,
          response: { statusCode, responseHTML, redirected }
        }
        this.proposeVisit(fetchResponse.location, visitOptions)
      }
    }
  }

  formSubmissionSucceededWithStreamResponse(_formSubmission, _fetchResponse) {
    this.view.clearSnapshotCache()
  }

  async formSubmissionFailedWithResponse(formSubmission, fetchResponse) {
    const preparedHTML = takeResponseHTML(fetchResponse)
    if (formSubmission != this.formSubmission) return

    const responseHTML = await (preparedHTML ?? fetchResponse.responseHTML)
    if (formSubmission != this.formSubmission) return

    if (responseHTML) {
      const snapshot = PageSnapshot.fromHTMLString(responseHTML)
      await new ViewTransitioner().renderChange(
        this.view.shouldTransitionTo(snapshot),
        async () => {
          if (formSubmission != this.formSubmission) return

          if (this.#shouldRenderError(snapshot, fetchResponse)) {
            await this.view.renderError(snapshot, this.currentVisit)
          } else {
            const reloadLocation = formSubmission.isSafe ? fetchResponse.location : undefined
            await this.view.renderPage(snapshot, false, true, this.currentVisit, reloadLocation)
          }
          if (snapshot.refreshScroll !== "preserve") {
            this.view.scrollToTop()
          }
        }
      )
      if (formSubmission == this.formSubmission) this.view.clearSnapshotCache()
    }
  }

  formSubmissionErrored(formSubmission, error) {
    console.error(error)
  }

  formSubmissionFinished(formSubmission) {
    // Not all adapters implement formSubmissionFinished
    if (typeof this.adapter.formSubmissionFinished === "function") {
      this.adapter.formSubmissionFinished(formSubmission)
    }
  }

  // Link prefetching

  linkPrefetchingIsEnabledForLocation(location) {
    // Not all adapters implement linkPrefetchingIsEnabledForLocation
    if (typeof this.adapter.linkPrefetchingIsEnabledForLocation === "function") {
      return this.adapter.linkPrefetchingIsEnabledForLocation(location)
    }

    return true
  }

  // Visit delegate

  visitStarted(visit) {
    this.delegate.visitStarted(visit)
  }

  visitCompleted(visit) {
    this.delegate.visitCompleted(visit)
    delete this.currentVisit
  }

  // Same-page links are no longer handled with a Visit.
  // This method is still needed for Turbo Native adapters.
  locationWithActionIsSamePage(location, action) {
    return false
  }

  // Visits

  get location() {
    return this.history.location
  }

  get restorationIdentifier() {
    return this.history.restorationIdentifier
  }

  #getActionForFormSubmission(formSubmission, fetchResponse) {
    const { submitter, formElement } = formSubmission
    return getVisitAction(submitter, formElement) || this.#getDefaultAction(fetchResponse)
  }

  #getDefaultAction(fetchResponse) {
    const sameLocationRedirect = fetchResponse.redirected && fetchResponse.location.href === this.location?.href
    return sameLocationRedirect ? "replace" : "advance"
  }

  #shouldRenderError(snapshot, fetchResponse) {
    const currentSignature = this.view.snapshot.headSnapshot.trackedElementSignature
    const newSignature = snapshot.headSnapshot.trackedElementSignature

    return fetchResponse.serverError ||
      (fetchResponse.clientError && snapshot.isVisitable && currentSignature !== "" && newSignature === "")
  }
}
