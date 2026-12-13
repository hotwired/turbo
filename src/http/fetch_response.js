import { expandURL } from "../core/url"

/**
 * Referenced by the events Turbo dispatches while making HTTP requests.
 */
export class FetchResponse {
  constructor(response) {
    /**
     * The `Response` instance.
     *
     * @type {Response}
     */
    this.response = response
  }

  /**
   * `true` if `Response.ok`, `false` otherwise.
   *
   * @returns {boolean}
   */
  get succeeded() {
    return this.response.ok
  }

  /**
   * `true` if the response did not succeed, `false` otherwise.
   *
   * @returns {boolean}
   */
  get failed() {
    return !this.succeeded
  }

  /**
   * `true` if the status is between 400 and 499, `false` otherwise.
   *
   * @returns {boolean}
   */
  get clientError() {
    return this.statusCode >= 400 && this.statusCode <= 499
  }

  /**
   * `true` if the status is between 500 and 599, `false` otherwise.
   *
   * @returns {boolean}
   */
  get serverError() {
    return this.statusCode >= 500 && this.statusCode <= 599
  }

  /**
   * The value of `Response.redirected`.
   *
   * @returns {boolean}
   */
  get redirected() {
    return this.response.redirected
  }

  /**
   * The value of `Response.url`.
   *
   * @returns {URL}
   */
  get location() {
    return expandURL(this.response.url)
  }

  /**
   * Truthy if the content type is HTML, falsy otherwise.
   *
   * @returns {RegExpMatchArray | "" | null}
   */
  get isHTML() {
    return this.contentType && this.contentType.match(/^(?:text\/([^\s;,]+\b)?html|application\/xhtml\+xml)\b/)
  }

  /**
   * The value of `Response.status`.
   *
   * @returns {number}
   */
  get statusCode() {
    return this.response.status
  }

  /**
   * The value of the `Content-Type` header.
   *
   * @returns {string | null}
   */
  get contentType() {
    return this.header("Content-Type")
  }

  /**
   * Clones the `Response`, then calls `Response.text()`.
   *
   * @returns {Promise<string>}
   */
  get responseText() {
    return this.response.clone().text()
  }

  /**
   * Clones the `Response` if it is HTML, then calls `Response.text()`. Resolves
   * to `undefined` if the response is not HTML.
   *
   * @returns {Promise<string | undefined>}
   */
  get responseHTML() {
    if (this.isHTML) {
      return this.response.clone().text()
    } else {
      return Promise.resolve(undefined)
    }
  }

  header(name) {
    return this.response.headers.get(name)
  }
}
