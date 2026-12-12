import { FetchRequest, FetchMethod, fetchMethodFromString, fetchEnctypeFromString, isSafe, setFetchRequestBody } from "../../http/fetch_request"
import { expandURL } from "../url"
import { clearBusyState, dispatch, getAttribute, getMetaContent, hasAttribute, markAsBusy } from "../../util"
import { StreamMessage } from "../streams/stream_message"
import { claimStreamResponse } from "../streams/stream_response"
import { storeResponseHTML } from "./response_html"
import { prefetchCache } from "./prefetch_cache"
import { config } from "../config"

export const FormSubmissionState = {
  initialized: "initialized",
  requesting: "requesting",
  waiting: "waiting",
  receiving: "receiving",
  stopping: "stopping",
  stopped: "stopped"
}

export const FormEnctype = {
  urlEncoded: "application/x-www-form-urlencoded",
  multipart: "multipart/form-data",
  plain: "text/plain"
}

export class FormSubmission {
  #responseCompletion

  state = FormSubmissionState.initialized

  static confirmMethod(message) {
    return Promise.resolve(confirm(message))
  }

  constructor(delegate, formElement, submitter, mustRedirect = false) {
    const method = getMethod(formElement, submitter)
    const action = getAction(getFormAction(formElement, submitter), method)
    const enctype = getEnctype(formElement, submitter)

    this.delegate = delegate
    this.formElement = formElement
    this.submitter = submitter
    this.fetchRequest = new FetchRequest(this, method, action, undefined, formElement, enctype)
    this.mustRedirect = mustRedirect
  }

  get method() {
    return this.fetchRequest.method
  }

  set method(value) {
    this.fetchRequest.method = value
  }

  get action() {
    return this.fetchRequest.url.toString()
  }

  set action(value) {
    this.fetchRequest.url = expandURL(value)
  }

  get body() {
    return this.fetchRequest.body
  }

  get enctype() {
    return this.fetchRequest.enctype
  }

  get isSafe() {
    return this.fetchRequest.isSafe
  }

  get location() {
    return this.fetchRequest.url
  }

  // The submission process

  async start() {
    const { initialized, requesting } = FormSubmissionState
    const confirmationMessage = getAttribute("data-turbo-confirm", this.submitter, this.formElement)

    if (typeof confirmationMessage === "string") {
      const confirmMethod = typeof config.forms.confirm === "function" ?
        config.forms.confirm :
        FormSubmission.confirmMethod

      const answer = await confirmMethod(confirmationMessage, this.formElement, this.submitter)
      if (!answer) {
        return
      }
    }

    if (this.state == initialized) {
      this.state = requesting
      const body = buildFormData(this.formElement, this.submitter)
      if (this.state != requesting) return

      setFetchRequestBody(this.fetchRequest, body)
      const response = await this.fetchRequest.perform()
      if (this.#responseCompletion) await this.#responseCompletion.finished
      return response
    }
  }

  stop() {
    const { stopping, stopped } = FormSubmissionState
    if (this.state != stopping && this.state != stopped) {
      this.state = stopping
      if (this.#responseCompletion) {
        if (this.submitter?.matches("input")) this.resetSubmitterText()
        // Let the navigator finish replacing the submission before dispatching submit-end.
        queueMicrotask(() => this.#finishRequest())
      }
      this.fetchRequest.cancel()
      return true
    }

    // A submit-end listener can replace this submission before its response renders.
    if (this.#responseCompletion) this.fetchRequest.cancel()
  }

  // Fetch request delegate

  prepareRequest(request) {
    if (!request.isSafe) {
      const token = getCookieValue(getMetaContent("csrf-param")) || getMetaContent("csrf-token")
      if (token) {
        request.headers["X-CSRF-Token"] = token
      }
    }

    if (this.requestAcceptsTurboStreamResponse(request)) {
      request.acceptResponseType(StreamMessage.contentType)
    }
  }

  requestStarted(request) {
    this.delegate.formSubmissionWillStart?.(this)
    this.state = FormSubmissionState.waiting
    if (!request.isSafe) prefetchCache.pause(request)
    if (this.submitter) config.forms.submitter.beforeSubmit(this.submitter)
    this.setSubmitsWith()
    markAsBusy(this.formElement)
    dispatch("turbo:submit-start", {
      target: this.formElement,
      detail: { formSubmission: this }
    })
    this.delegate.formSubmissionStarted(this)
  }

  requestPreventedHandlingResponse(request, response) {
    prefetchCache.clear()
    this.result = { success: response.succeeded, fetchResponse: response }
    claimStreamResponse(response, (body) => this.#finishWithResponse(response, body))

    if (response.succeeded && !this.isSafe && response.contentType?.startsWith(StreamMessage.contentType)) {
      this.delegate.formSubmissionSucceededWithStreamResponse?.(this, response)
    }
  }

  requestSucceededWithResponse(request, response) {
    if (response.clientError || response.serverError) {
      this.delegate.formSubmissionFailedWithResponse(this, response)
      return
    }

    prefetchCache.clear()

    if (this.requestMustRedirect(request) && responseSucceededWithoutRedirect(response)) {
      const error = new Error("Form responses must redirect to another location")
      this.delegate.formSubmissionErrored(this, error)
    } else if (response.isHTML) {
      return this.#finishWithResponse(response)
    } else {
      this.state = FormSubmissionState.receiving
      this.result = { success: true, fetchResponse: response }
      this.delegate.formSubmissionSucceededWithResponse(this, response)
    }
  }

  requestFailedWithResponse(request, response) {
    this.result = { success: false, fetchResponse: response }
    if (response.isHTML) return this.#finishWithResponse(response)

    this.delegate.formSubmissionFailedWithResponse(this, response)
  }

  requestErrored(request, error) {
    this.result = { success: false, error }
    this.delegate.formSubmissionErrored(this, error)
  }

  requestFinished() {
    if (!this.#responseCompletion || this.#isRequestAborted) this.#finishRequest()
  }

  // Private

  async #finishWithResponse(fetchResponse, streamBody) {
    const isStream = streamBody !== undefined
    if (this.#isRequestAborted && !isStream) return

    if (!this.#isRequestAborted) this.state = FormSubmissionState.receiving
    let finish
    const finished = new Promise((resolve) => (finish = resolve))
    this.#responseCompletion = { finished, finish, shouldClearResultOnAbort: isStream || fetchResponse.succeeded }

    let responseHTML
    try {
      responseHTML = await (streamBody ?? fetchResponse.responseHTML)
      if (!isStream && fetchResponse.succeeded && !this.#isRequestAborted) {
        this.result = { success: true, fetchResponse }
      }
    } catch (error) {
      if (!this.#isRequestAborted) this.requestErrored(this.fetchRequest, error)
    } finally {
      this.#finishRequest()
    }

    if (this.#isRequestAborted || responseHTML == null) return
    if (isStream) return responseHTML

    const succeeded = fetchResponse.succeeded
    if (succeeded && !responseHTML && fetchResponse.redirected && this.requestMustRedirect(this.fetchRequest)) return

    storeResponseHTML(fetchResponse, responseHTML)
    if (succeeded) return this.delegate.formSubmissionSucceededWithResponse(this, fetchResponse, responseHTML)
    return this.delegate.formSubmissionFailedWithResponse(this, fetchResponse)
  }

  #finishRequest() {
    if (this.state == FormSubmissionState.stopped) return

    const responseCompletion = this.#responseCompletion
    if (responseCompletion?.shouldClearResultOnAbort && this.#isRequestAborted) this.result = undefined
    this.state = FormSubmissionState.stopped
    prefetchCache.resume(this.fetchRequest)

    try {
      if (this.submitter) config.forms.submitter.afterSubmit(this.submitter)
      this.resetSubmitterText()
      clearBusyState(this.formElement)
      dispatch("turbo:submit-end", {
        target: this.formElement,
        detail: { formSubmission: this, ...this.result }
      })
      this.delegate.formSubmissionFinished(this)
    } finally {
      this.#responseCompletion = undefined
      responseCompletion?.finish()
    }
  }

  get #isRequestAborted() {
    const { abortSignal, fetchOptions } = this.fetchRequest
    return abortSignal.aborted || fetchOptions.signal?.aborted === true
  }

  setSubmitsWith() {
    if (!this.submitter || !this.submitsWith) return

    if (this.submitter.matches("button")) {
      this.originalSubmitText = this.submitter.innerHTML
      this.submitter.innerHTML = this.submitsWith
    } else if (this.submitter.matches("input")) {
      const input = this.submitter
      this.originalSubmitText = input.value
      input.value = this.submitsWith
    }
  }

  resetSubmitterText() {
    const { submitter, originalSubmitText } = this
    if (!submitter || originalSubmitText == null) return

    this.originalSubmitText = undefined
    if (submitter.matches("button")) {
      submitter.innerHTML = originalSubmitText
    } else if (submitter.matches("input")) {
      submitter.value = originalSubmitText
    }
  }

  requestMustRedirect(request) {
    return !request.isSafe && this.mustRedirect
  }

  requestAcceptsTurboStreamResponse(request) {
    return !request.isSafe || hasAttribute("data-turbo-stream", this.submitter, this.formElement)
  }

  get submitsWith() {
    return this.submitter?.getAttribute("data-turbo-submits-with")
  }
}

function buildFormData(formElement, submitter) {
  const formData = new FormData(formElement)
  const name = submitter?.getAttribute("name")
  const value = submitter?.getAttribute("value")

  if (name) {
    formData.append(name, value || "")
  }

  return formData
}

function getCookieValue(cookieName) {
  if (cookieName != null) {
    const cookies = document.cookie ? document.cookie.split("; ") : []
    const cookie = cookies.find((cookie) => cookie.startsWith(cookieName))
    if (cookie) {
      const value = cookie.split("=").slice(1).join("=")
      return value ? decodeURIComponent(value) : undefined
    }
  }
}

function responseSucceededWithoutRedirect(response) {
  return response.statusCode == 200 && !response.redirected
}

function getFormAction(formElement, submitter) {
  const formElementAction = typeof formElement.action === "string" ? formElement.action : null

  if (submitter?.hasAttribute("formaction")) {
    return submitter.getAttribute("formaction") || ""
  } else {
    return formElement.getAttribute("action") || formElementAction || ""
  }
}

function getAction(formAction, fetchMethod) {
  const action = expandURL(formAction)

  if (isSafe(fetchMethod)) {
    action.search = ""
  }

  return action
}

function getMethod(formElement, submitter) {
  const method = submitter?.getAttribute("formmethod") || formElement.getAttribute("method") || ""
  return fetchMethodFromString(method.toLowerCase()) || FetchMethod.get
}

function getEnctype(formElement, submitter) {
  return fetchEnctypeFromString(submitter?.getAttribute("formenctype") || formElement.enctype)
}
