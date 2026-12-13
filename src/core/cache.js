import { setMetaContent } from "../util"

export class Cache {
  constructor(session) {
    this.session = session
  }

  /**
   * Removes all entries from the Turbo Drive page cache. Call this when state
   * has changed on the server that may affect cached pages.
   *
   * @returns {void}
   */
  clear() {
    this.session.clearCache()
  }

  resetCacheControl() {
    this.#setCacheControl("")
  }

  exemptPageFromCache() {
    this.#setCacheControl("no-cache")
  }

  exemptPageFromPreview() {
    this.#setCacheControl("no-preview")
  }

  #setCacheControl(value) {
    setMetaContent("turbo-cache-control", value)
  }
}
