import { FetchResponse } from "./fetch_response"
import { expandURL } from "../core/url"
import { dispatch } from "../util"
import { fetch } from "./fetch"

export function fetchMethodFromString(method) {
  switch (method.toLowerCase()) {
    case "get":
      return FetchMethod.get
    case "post":
      return FetchMethod.post
    case "put":
      return FetchMethod.put
    case "patch":
      return FetchMethod.patch
    case "delete":
      return FetchMethod.delete
  }
}

export const FetchMethod = {
  get: "get",
  post: "post",
  put: "put",
  patch: "patch",
  delete: "delete"
}

export function fetchEnctypeFromString(encoding) {
  switch (encoding.toLowerCase()) {
    case FetchEnctype.multipart:
      return FetchEnctype.multipart
    case FetchEnctype.plain:
      return FetchEnctype.plain
    default:
      return FetchEnctype.urlEncoded
  }
}

export const FetchEnctype = {
  urlEncoded: "application/x-www-form-urlencoded",
  multipart: "multipart/form-data",
  plain: "text/plain"
}

/**
 * Referenced by the events Turbo dispatches while making HTTP requests.
 */
export class FetchRequest {
  abortController = new AbortController()
  #resolveRequestPromise = (_value) => {}
  #adoptedRequest = null

  constructor(delegate, method, location, requestBody = new URLSearchParams(), target = null, enctype = FetchEnctype.urlEncoded) {
    const [url, body] = buildResourceAndBody(expandURL(location), method, requestBody, enctype)

    this.delegate = delegate
    /**
     * The request's URL.
     *
     * @type {URL}
     */
    this.url = url
    /**
     * The element responsible for initiating the request.
     *
     * @type {HTMLFormElement | HTMLAnchorElement | import("../elements/frame_element").FrameElement | null}
     */
    this.target = target
    /**
     * The request's configuration options.
     *
     * @type {RequestInit}
     */
    this.fetchOptions = {
      credentials: "same-origin",
      redirect: "follow",
      method: method.toUpperCase(),
      headers: { ...this.defaultHeaders },
      body: body,
      signal: this.abortSignal,
      referrer: this.delegate.referrer?.href
    }
    /**
     * The `HTMLFormElement.enctype` value.
     *
     * @type {"application/x-www-form-urlencoded" | "multipart/form-data" | "text/plain"}
     */
    this.enctype = enctype
  }

  /**
   * Gets the HTTP verb. Turbo sets it in uppercase (for example `"GET"`).
   *
   * @returns {string}
   */
  get method() {
    return this.fetchOptions.method
  }

  /**
   * Sets the HTTP verb. Falls back to `"GET"` if the value is not one of
   * `"get"`, `"post"`, `"put"`, `"patch"` or `"delete"`.
   *
   * @param {string} value
   */
  set method(value) {
    const fetchBody = this.isSafe ? this.url.searchParams : this.fetchOptions.body || new FormData()
    const fetchMethod = fetchMethodFromString(value) || FetchMethod.get

    this.url.search = ""

    const [url, body] = buildResourceAndBody(this.url, fetchMethod, fetchBody, this.enctype)

    this.url = url
    this.fetchOptions.body = body
    this.fetchOptions.method = fetchMethod.toUpperCase()
  }

  /**
   * Gets the request's HTTP headers.
   *
   * @returns {Headers | Object<string, string>}
   */
  get headers() {
    return this.fetchOptions.headers
  }

  /**
   * Sets the request's HTTP headers.
   *
   * @param {Headers | Object<string, string>} value
   */
  set headers(value) {
    this.fetchOptions.headers = value
  }

  /**
   * Gets the request's body: a `URLSearchParams` instance for `"GET"` requests
   * and URL-encoded forms, `FormData` otherwise. A `turbo:before-fetch-request`
   * listener can replace it with any other body `fetch` accepts.
   *
   * @returns {BodyInit | null}
   */
  get body() {
    if (this.isSafe) {
      return this.url.searchParams
    } else {
      return this.fetchOptions.body
    }
  }

  /**
   * Sets the body of a request other than `"GET"`. For `"GET"` requests, change
   * `params` instead.
   *
   * @param {BodyInit | null} value
   */
  set body(value) {
    this.fetchOptions.body = value
  }

  get location() {
    return this.url
  }

  /**
   * The `URLSearchParams` instance for `"GET"` requests.
   *
   * @returns {URLSearchParams}
   */
  get params() {
    return this.url.searchParams
  }

  get entries() {
    return this.body ? Array.from(this.body.entries()) : []
  }

  cancel() {
    this.abortController.abort()
    this.#adoptedRequest?.cancel()
  }

  async perform() {
    const { fetchOptions } = this
    this.delegate.prepareRequest(this)
    const event = await this.#allowRequestToBeIntercepted(fetchOptions)
    try {
      this.delegate.requestStarted(this)

      if (event.detail.fetchRequest) {
        this.#adoptedRequest = event.detail.fetchRequest
        if (this.abortSignal.aborted) this.#adoptedRequest.cancel()
        this.response = this.#adoptedRequest.response
      } else {
        this.response = fetch(this.url.href, fetchOptions)
      }

      const response = await this.response
      if (this.#adoptedRequest && this.abortSignal.aborted) return
      return await this.receive(response)
    } catch (error) {
      if (error.name !== "AbortError") {
        if (this.#willDelegateErrorHandling(error)) {
          this.delegate.requestErrored(this, error)
        }
      }
    } finally {
      this.delegate.requestFinished(this)
    }
  }

  async receive(response) {
    const fetchResponse = new FetchResponse(response)
    const event = dispatch("turbo:before-fetch-response", {
      cancelable: true,
      detail: { fetchResponse },
      target: this.target
    })
    let responseHandling
    if (event.defaultPrevented) {
      responseHandling = this.delegate.requestPreventedHandlingResponse(this, fetchResponse)
    } else if (fetchResponse.succeeded) {
      responseHandling = this.delegate.requestSucceededWithResponse(this, fetchResponse)
    } else {
      responseHandling = this.delegate.requestFailedWithResponse(this, fetchResponse)
    }
    Promise.resolve(responseHandling).catch((error) => {
      if (error?.name !== "AbortError") throw error
    })
    return fetchResponse
  }

  get defaultHeaders() {
    return {
      Accept: "text/html, application/xhtml+xml"
    }
  }

  get isSafe() {
    return isSafe(this.method)
  }

  get abortSignal() {
    return this.abortController.signal
  }

  acceptResponseType(mimeType) {
    this.headers["Accept"] = [mimeType, this.headers["Accept"]].join(", ")
  }

  async #allowRequestToBeIntercepted(fetchOptions) {
    const requestInterception = new Promise((resolve) => (this.#resolveRequestPromise = resolve))
    const event = dispatch("turbo:before-fetch-request", {
      cancelable: true,
      detail: {
        fetchOptions,
        url: this.url,
        resume: this.#resolveRequestPromise
      },
      target: this.target
    })
    this.url = event.detail.url
    if (event.defaultPrevented) await requestInterception

    return event
  }

  #willDelegateErrorHandling(error) {
    const event = dispatch("turbo:fetch-request-error", {
      target: this.target,
      cancelable: true,
      detail: { request: this, error: error }
    })

    return !event.defaultPrevented
  }
}

export function isSafe(fetchMethod) {
  return fetchMethodFromString(fetchMethod) == FetchMethod.get
}

function buildResourceAndBody(resource, method, requestBody, enctype) {
  const searchParams =
    Array.from(requestBody).length > 0
      ? new URLSearchParams(entriesExcludingFiles(requestBody))
      : new URLSearchParams(resource.searchParams)

  if (isSafe(method)) {
    return [mergeIntoURLSearchParams(resource, searchParams), null]
  } else if (enctype == FetchEnctype.urlEncoded) {
    return [resource, searchParams]
  } else {
    return [resource, requestBody]
  }
}

function entriesExcludingFiles(requestBody) {
  const entries = []

  for (const [name, value] of requestBody) {
    if (value instanceof File) continue
    else entries.push([name, value])
  }

  return entries
}

function mergeIntoURLSearchParams(url, requestBody) {
  const searchParams = new URLSearchParams(entriesExcludingFiles(requestBody))

  url.search = searchParams.toString()

  return url
}
