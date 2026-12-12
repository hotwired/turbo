import { expandURL } from "../core/url"

export class FetchResponse {
  constructor(response) {
    this.response = response
  }

  get succeeded() {
    return this.response.ok
  }

  get failed() {
    return !this.succeeded
  }

  get clientError() {
    return this.statusCode >= 400 && this.statusCode <= 499
  }

  get serverError() {
    return this.statusCode >= 500 && this.statusCode <= 599
  }

  get redirected() {
    return this.response.redirected
  }

  get location() {
    return expandURL(this.response.url)
  }

  get isHTML() {
    return this.contentType && this.contentType.match(/^(?:text\/([^\s;,]+\b)?html|application\/xhtml\+xml)\b/)
  }

  get statusCode() {
    return this.response.status
  }

  get contentType() {
    return this.header("Content-Type")
  }

  get responseText() {
    return this.#decodedHTML ?? this.response.clone().text()
  }

  get responseHTML() {
    return this.#decodedHTML ?? Promise.resolve(undefined)
  }

  get #decodedHTML() {
    if (!this.isHTML) return

    const response = this.response.clone()
    const decoder = response.body && this.#decoderForContentType
    if (!decoder) return response.text()

    return response.arrayBuffer().then((buffer) => {
      const bytes = new Uint8Array(buffer)
      // The UTF-8 byte order mark takes precedence over a declared charset.
      if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
        return new TextDecoder().decode(bytes)
      }

      return decoder.decode(bytes)
    })
  }

  get #decoderForContentType() {
    const charset = getCharset(this.contentType)
    if (charset) {
      try {
        const decoder = new TextDecoder(charset)
        if (decoder.encoding !== "utf-8") return decoder
      } catch {
        // an unknown charset falls back to the UTF-8 decoding of Response#text
      }
    }
    return null
  }

  header(name) {
    return this.response.headers.get(name)
  }
}

function getCharset(contentType) {
  if (!contentType) return

  // A quoted value can include semicolons, including when the closing quote is missing.
  const parameters = contentType.matchAll(/;\s*([^;=\s]+)\s*=\s*(?:"((?:[^"\\]|\\.|\\$)*)(?:"|$)|([^;]*))/g)
  for (const [, name, quotedValue, token] of parameters) {
    if (name.toLowerCase() === "charset") {
      return quotedValue?.replace(/\\(.)/g, "$1") ?? token
    }
  }
}
