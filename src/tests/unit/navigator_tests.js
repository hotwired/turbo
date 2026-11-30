import { assert } from "@open-wc/testing"
import { Navigator } from "../../core/drive/navigator"

const PAGE_HTML = "<html><head></head><body><h1>Page</h1></body></html>"

function buildNavigator() {
  const proposals = []
  const renders = []
  const delegate = {
    adapter: {},
    history: { location: new URL("http://localhost/current") },
    view: {
      snapshot: {
        rootLocation: new URL("http://localhost/"),
        headSnapshot: { trackedElementSignature: "" }
      },
      clearSnapshotCache() {},
      shouldTransitionTo() {
        return false
      },
      renderError() {
        renders.push("error")
      },
      renderPage() {
        renders.push("page")
      },
      scrollToTop() {}
    },
    allowsVisitingLocationWithAction() {
      return true
    },
    visitProposedToLocation(location, options) {
      proposals.push({ location, options })
    },
    visitStarted() {},
    visitCompleted() {}
  }

  return { navigator: new Navigator(delegate), proposals, renders }
}

function deferred() {
  let resolve
  const promise = new Promise(callback => resolve = callback)
  return { promise, resolve }
}

test("a superseded form submission does not propose a visit when its body resolves", async () => {
  const { navigator, proposals } = buildNavigator()
  const body = deferred()
  const superseded = { isSafe: false }
  navigator.formSubmission = superseded

  const handled = navigator.formSubmissionSucceededWithResponse(superseded, {
    responseHTML: body.promise,
    redirected: false,
    location: new URL("http://localhost/superseded"),
    statusCode: 200
  })
  navigator.formSubmission = { isSafe: false }
  body.resolve(PAGE_HTML)
  await handled

  assert.deepEqual(proposals, [])
})

test("a current form submission proposes a visit when its body resolves", async () => {
  const { navigator, proposals } = buildNavigator()
  const body = deferred()
  const current = { isSafe: false }
  navigator.formSubmission = current

  const handled = navigator.formSubmissionSucceededWithResponse(current, {
    responseHTML: body.promise,
    redirected: false,
    location: new URL("http://localhost/next"),
    statusCode: 200
  })
  body.resolve(PAGE_HTML)
  await handled

  assert.equal(proposals.length, 1)
  assert.equal(proposals[0].location.href, "http://localhost/next")
  assert.equal(proposals[0].options.action, "advance")
})

test("a superseded form submission does not render its late error response", async () => {
  const { navigator, renders } = buildNavigator()
  const body = deferred()
  const superseded = { isSafe: true }
  navigator.formSubmission = superseded

  const handled = navigator.formSubmissionFailedWithResponse(superseded, {
    responseHTML: body.promise,
    location: new URL("http://localhost/superseded"),
    statusCode: 500,
    serverError: true
  })
  navigator.formSubmission = { isSafe: false }
  body.resolve(PAGE_HTML)
  await handled

  assert.deepEqual(renders, [])
})
