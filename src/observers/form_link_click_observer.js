import { LinkClickObserver } from "./link_click_observer"
import { hasFormCleanup, registerFormCleanup } from "../core/drive/form_submission"
import { getVisitAction } from "../util"

export class FormLinkClickObserver {
  constructor(delegate, element) {
    this.delegate = delegate
    this.linkInterceptor = new LinkClickObserver(this, element)
  }

  start() {
    this.linkInterceptor.start()
  }

  stop() {
    this.linkInterceptor.stop()
  }

  // Link hover observer delegate

  canPrefetchRequestToLocation(link, location) {
    return false
  }

  prefetchAndCacheRequestToLocation(link, location) {
    return
  }

  // Link click observer delegate

  willFollowLinkToLocation(link, location, originalEvent) {
    return (
      this.delegate.willSubmitFormLinkToLocation(link, location, originalEvent) &&
      (link.hasAttribute("data-turbo-method") || link.hasAttribute("data-turbo-stream"))
    )
  }

  followedLinkToLocation(link, location) {
    const form = document.createElement("form")

    const type = "hidden"
    for (const [name, value] of location.searchParams) {
      form.append(Object.assign(document.createElement("input"), { type, name, value }))
    }

    const action = Object.assign(location, { search: "" })
    form.setAttribute("data-turbo", "true")
    form.setAttribute("action", action.href)
    form.setAttribute("hidden", "")

    const method = link.getAttribute("data-turbo-method")
    if (method) form.setAttribute("method", method)

    const turboFrame = link.getAttribute("data-turbo-frame")
    if (turboFrame) form.setAttribute("data-turbo-frame", turboFrame)

    const turboAction = getVisitAction(link)
    if (turboAction) form.setAttribute("data-turbo-action", turboAction)

    const turboConfirm = link.getAttribute("data-turbo-confirm")
    if (turboConfirm) form.setAttribute("data-turbo-confirm", turboConfirm)

    const turboStream = link.hasAttribute("data-turbo-stream")
    if (turboStream) form.setAttribute("data-turbo-stream", "")

    this.delegate.submittedFormLinkToLocation(link, location, form)

    const removeForm = () => {
      form.removeEventListener("turbo:submit-end", removeForm)
      form.remove()
    }

    document.body.appendChild(form)
    form.addEventListener("turbo:submit-end", removeForm, { once: true })
    registerFormCleanup(form, removeForm)
    requestAnimationFrame(() => {
      if (!form.isConnected) return

      let submitEvent
      const captureSubmit = (event) => {
        if (event.target === form) submitEvent = event
      }
      window.addEventListener("submit", captureSubmit, true)
      try {
        form.requestSubmit()
      } finally {
        window.removeEventListener("submit", captureSubmit, true)
      }
      if (submitEvent?.defaultPrevented && hasFormCleanup(form)) {
        removeForm()
      }
    })
  }
}
