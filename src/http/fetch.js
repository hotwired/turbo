import { uuid } from "../util"
import { LimitedSet } from "../core/drive/limited_set"

export const recentRequests = new LimitedSet(20)

function fetchWithTurboHeaders(url, options = {}) {
  return fetchWithRequestId(url, options)
}

export function fetchWithRequestId(url, options, receiveRequestId) {
  const modifiedHeaders = new Headers(options.headers || {})
  const requestUID = uuid()
  recentRequests.add(requestUID)
  modifiedHeaders.append("X-Turbo-Request-Id", requestUID)

  receiveRequestId?.(requestUID)

  return window.fetch(url, {
    ...options,
    headers: modifiedHeaders
  })
}

export { fetchWithTurboHeaders as fetch }
