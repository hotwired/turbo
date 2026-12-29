import { expect, test } from "@playwright/test"

const heldRequests = new WeakMap()
const pageErrors = new WeakMap()

test.beforeEach(async ({ page }) => {
  pageErrors.set(page, [])
  page.on("pageerror", (error) => pageErrors.get(page).push(error.message))
  await page.goto("/src/tests/fixtures/frames/form_submission_lifecycle.html")
  await page.evaluate(() => {
    window.frameFormEvents = []
    window.frameFormSubmissions = new Map()
    for (const type of ["turbo:before-fetch-request", "turbo:submit-start", "turbo:submit-end"]) {
      addEventListener(type, (event) => {
        const { formSubmission } = event.detail
        const formId = formSubmission?.formElement.id || event.target.id
        window.frameFormEvents.push([type, formId])
        if (formSubmission) window.frameFormSubmissions.set(formId, formSubmission)
      })
    }
  })
})

test.afterEach(async ({ page }) => {
  const requests = heldRequests.get(page) || []
  for (const request of requests) request.release()
  await Promise.all(requests.map((request) => request.finished))
  expect(pageErrors.get(page)).toEqual([])
})

for (const formId of ["external-form", "form-a"]) {
  test(`removing the destination cancels the GET submitted by ${formId}`, async ({ page }) => {
    const gate = await holdRequests(page)
    await submitForm(page, formId)
    await gate.arrived
    const [held] = gate.requests
    const failed = page.waitForEvent("requestfailed", (request) => request === held.request)

    await page.locator("#destination").evaluate((frame) => frame.remove())

    expect(await submissionAborted(page, formId)).toEqual(true)
    await failed
    await submissionEnded(page, formId)
    await expect(page).toHaveURL(/\/frames\/form_submission_lifecycle\.html$/)
  })
}

test("removing the source preserves a GET aimed at another connected frame", async ({ page }) => {
  const gate = await holdRequests(page)
  await submitForm(page, "form-a")
  await gate.arrived

  await page.locator("#source-a").evaluate((frame) => frame.remove())

  expect(await submissionAborted(page, "form-a")).toEqual(false)
  gate.requests[0].release()
  await expect(page.locator("#destination")).toHaveText("Updated destination")
  await submissionEnded(page, "form-a")
})

test("removing the destination cancels GET submissions from both source frames", async ({ page }) => {
  const gate = await holdRequests(page, 2)
  await submitForm(page, "form-a")
  await submitForm(page, "form-c")
  await gate.arrived
  const failures = gate.requests.map(({ request }) => page.waitForEvent("requestfailed", (failed) => failed === request))

  await page.locator("#destination").evaluate((frame) => frame.remove())

  expect(await submissionAborted(page, "form-a")).toEqual(true)
  expect(await submissionAborted(page, "form-c")).toEqual(true)
  await Promise.all(failures)
  await submissionEnded(page, "form-a")
  await submissionEnded(page, "form-c")
})

test("finishing one GET does not unregister another source's pending submission", async ({ page }) => {
  const gate = await holdRequests(page, 2)
  await submitForm(page, "form-a")
  await submitForm(page, "form-c")
  await gate.arrived
  const first = gate.requests.find(({ request }) => new URL(request.url()).searchParams.get("source") === "a")
  const second = gate.requests.find(({ request }) => new URL(request.url()).searchParams.get("source") === "c")
  first.release()
  await submissionEnded(page, "form-a")
  await expect(page.locator("#destination")).toHaveText("Updated destination")
  const failed = page.waitForEvent("requestfailed", (request) => request === second.request)

  await page.locator("#destination").evaluate((frame) => frame.remove())

  expect(await submissionAborted(page, "form-c")).toEqual(true)
  await failed
  await submissionEnded(page, "form-c")
})

test("declining confirmation does not start a frame form submission", async ({ page }) => {
  await deferConfirmation(page)
  await submitForm(page, "form-a")
  await page.waitForFunction(() => window.confirmationAsked)

  await page.evaluate(() => window.answerConfirmation(false))
  await page.waitForFunction(() => window.confirmationResolved)
  await page.locator("#destination").evaluate((frame) => frame.remove())

  expect(await page.evaluate(() => window.frameFormEvents)).toEqual([])
})

test("removing the destination while confirming prevents the accepted GET from starting", async ({ page }) => {
  await deferConfirmation(page)
  await submitForm(page, "form-a")
  await page.waitForFunction(() => window.confirmationAsked)

  await page.locator("#destination").evaluate((frame) => frame.remove())
  await page.evaluate(() => window.answerConfirmation(true))
  await page.waitForFunction(() => window.confirmationResolved)

  expect(await page.evaluate(() => window.frameFormEvents)).toEqual([])
})

test("removing the destination preserves a POST Turbo Stream response", async ({ page }) => {
  const gate = await holdRequests(page, 1, "**/__turbo/messages")
  await submitForm(page, "post-form")
  await gate.arrived

  await page.locator("#destination").evaluate((frame) => frame.remove())

  expect(await submissionAborted(page, "post-form")).toEqual(false)
  gate.requests[0].release()
  await expect(page.locator("#messages .message")).toHaveText("POST applied")
  await submissionEnded(page, "post-form")
})

test("moving the connected destination atomically preserves its GET submission", async ({ page }) => {
  const gate = await holdRequests(page)
  await submitForm(page, "form-a")
  await gate.arrived

  await page.locator("#destination").evaluate((frame) => document.getElementById("moved-frames").append(frame))

  expect(await submissionAborted(page, "form-a")).toEqual(false)
  gate.requests[0].release()
  await expect(page.locator("#moved-frames #destination")).toHaveText("Updated destination")
  await submissionEnded(page, "form-a")
})

test("removing a destination with recurse preserves its GET submission", async ({ page }) => {
  const gate = await holdRequests(page)
  await page.locator("#destination").evaluate((frame) => frame.setAttribute("recurse", "nested"))
  await submitForm(page, "external-form")
  await gate.arrived

  await page.locator("#destination").evaluate((frame) => {
    window.detachedDestination = frame
    frame.remove()
  })

  expect(await submissionAborted(page, "external-form")).toEqual(false)
  gate.requests[0].release()
  await page.waitForFunction(() => window.detachedDestination.textContent.includes("Updated destination"))
  await submissionEnded(page, "external-form")
})

test("a failed submission renders in the targeted frame when the response only contains that frame", async ({ page }) => {
  await respondToSubmissions(page, `<turbo-frame id="destination"><h2>Name is missing</h2></turbo-frame>`, 422)
  await submitForm(page, "form-a")

  await expect(page.locator("#destination")).toHaveText("Name is missing")
  await expect(page.locator("#source-a #form-a")).toBeAttached()
  await expect(page).toHaveURL(/\/frames\/form_submission_lifecycle\.html$/)
})

test("a failed submission renders an image in the targeted frame", async ({ page }) => {
  await respondToSubmissions(page, `<turbo-frame id="destination"><img alt="Name is missing"></turbo-frame>`, 422)
  await submitForm(page, "form-a")

  await expect(page.locator("#destination img")).toBeAttached()
  await expect(page.locator("#source-a #form-a")).toBeAttached()
})

for (const [description, ownFrame] of [
  ["contains both frames", `<turbo-frame id="source-a"><h2>Name is missing</h2></turbo-frame>`],
  ["loads the form's own frame", `<turbo-frame id="wrapper" src="/wrapper.html" recurse="source-a"></turbo-frame>`]
]) {
  test(`a failed submission renders in the form's own frame when the response ${description}`, async ({ page }) => {
    await page.route("**/wrapper.html", (route) => {
      const body = `<turbo-frame id="wrapper"><turbo-frame id="source-a"><h2>Name is missing</h2></turbo-frame></turbo-frame>`
      return route.fulfill({ contentType: "text/html", body })
    })
    await respondToSubmissions(page, `${ownFrame}<turbo-frame id="destination"><h2>Unrelated</h2></turbo-frame>`, 422)
    await submitForm(page, "form-a")

    await expect(page.locator("#source-a")).toHaveText("Name is missing")
    await expect(page.locator("#destination")).toHaveText("Original destination")
  })
}

for (const [description, frameId, response] of [
  ["the form's own frame", "source-a", `<turbo-frame id="source-a">Name is missing</turbo-frame><turbo-frame id="destination">Unrelated</turbo-frame>`],
  ["the targeted frame", "destination", `<turbo-frame id="destination">Name is missing</turbo-frame>`]
]) {
  test(`a failed submission renders in ${description} when a turbo:submit-end listener reads the response`, async ({ page }) => {
    await respondToSubmissions(page, response, 422)
    await page.evaluate(() => {
      addEventListener("turbo:submit-end", ({ detail: { fetchResponse } }) => fetchResponse.response.text(), { once: true })
    })
    await submitForm(page, "form-a")

    await expect(page.locator(`#${frameId}`)).toHaveText("Name is missing")
  })
}

for (const [description, status, frame] of [
  ["is empty", 422, `<turbo-frame id="destination"> </turbo-frame>`],
  ["loads its content", 422, `<turbo-frame id="destination" src="/cart">Loading</turbo-frame>`],
  ["belongs to a server error", 500, `<turbo-frame id="destination">Your cart is empty</turbo-frame>`]
]) {
  test(`a failed submission keeps the targeted frame when the one in the response ${description}`, async ({ page }) => {
    await respondToSubmissions(page, `<h1>Error</h1>${frame}`, status)
    await submitForm(page, "form-a")

    await expect(page.locator("#source-a")).toHaveText("Content missing")
    await expect(page.locator("#destination")).toHaveText("Original destination")
    await expect.poll(() => pageErrors.get(page).splice(0).length).toEqual(1)
  })
}

test("a failed submission reports the missing frame when the targeted frame was removed", async ({ page }) => {
  await respondToSubmissions(page, `<turbo-frame id="destination"><h2>Name is missing</h2></turbo-frame>`, 422)
  await page.locator("#form-a").evaluate((form) => {
    form.method = "post"
    form.action += "?"
    addEventListener("turbo:before-fetch-response", () => document.getElementById("destination").remove())
  })
  await submitForm(page, "form-a")

  await expect(page.locator("#source-a")).toHaveText("Content missing")
  await expect.poll(() => pageErrors.get(page).splice(0).length).toEqual(1)
})

test("a failed submission from a frame without an id renders in the targeted frame", async ({ page }) => {
  await respondToSubmissions(page, `<turbo-frame id="destination">Name is missing</turbo-frame>`, 422)
  await page.locator("#source-a").evaluate((frame) => frame.removeAttribute("id"))
  await submitForm(page, "form-a")

  await expect(page.locator("#destination")).toHaveText("Name is missing")
  await expect(page.locator("#form-a")).toBeAttached()
})

test("a failed submission does not replace a page that was loaded into the targeted frame in the meantime", async ({ page }) => {
  await respondToSubmissions(page, `<turbo-frame id="destination"><h2>Name is missing</h2></turbo-frame>`, 422)
  const gate = await holdRequests(page)
  await submitForm(page, "form-a")
  await gate.arrived

  await page.route("**/newer.html", (route) => {
    return route.fulfill({ contentType: "text/html", body: `<turbo-frame id="destination"><h2>Newer page</h2></turbo-frame>` })
  })
  await page.locator("#destination").evaluate((frame) => frame.src = "/newer.html")
  await expect(page.locator("#destination")).toHaveText("Newer page")

  gate.requests[0].release()
  await expect(page.locator("#source-a")).toHaveText("Content missing")
  await expect(page.locator("#destination")).toHaveText("Newer page")
  await expect.poll(() => pageErrors.get(page).splice(0).length).toEqual(1)
})

for (const [description, loadNewerPage] of [
  ["a page that was loaded", (frame) => frame.src = "/newer.html"],
  ["the result of a newer submission", (frame) => {
    const form = frame.closest("form")
    form.action = "/newer.html"
    form.requestSubmit()
  }]
]) {
  test(`a failed submission keeps the form and ${description} in a targeted frame inside of it`, async ({ page }) => {
    await page.route("**/newer.html*", (route) => {
      return route.fulfill({ contentType: "text/html", body: `<turbo-frame id="destination"><h2>Newer page</h2></turbo-frame>` })
    })
    await page.locator("#form-a").evaluate((form) => form.append(document.getElementById("destination")))
    await respondToSubmissions(page, `<turbo-frame id="destination"><h2>Name is missing</h2></turbo-frame>`, 422)
    await holdResponseHTML(page)
    await submitForm(page, "form-a")
    await submissionEnded(page, "form-a")

    await page.locator("#destination").evaluate(loadNewerPage)
    await expect(page.locator("#destination")).toHaveText("Newer page")

    await page.evaluate(() => window.finishResponse())
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)))
    await expect(page.locator("#form-a #destination")).toHaveText("Newer page")
  })
}

for (const [description, formId, stream] of [
  ["from the same form", "form-a", false],
  ["from another frame", "form-c", false],
  ["with a stream response", "form-a", true]
]) {
  test(`a failed submission does not replace the result of a newer one ${description} in the targeted frame`, async ({ page }) => {
    await submitForm(page, "form-a")
    await expect(page.locator("#destination")).toHaveText("Updated destination")

    await respondToSubmissions(page, `<turbo-frame id="destination"><h2>Name is missing</h2></turbo-frame>`, 422)
    await holdResponseHTML(page)
    await submitForm(page, "form-a")
    await submissionEnded(page, "form-a")

    if (stream) {
      const body = `<turbo-stream action="update" target="destination"><template>Newer result</template></turbo-stream>`
      await respondToSubmissions(page, body, 200, "text/vnd.turbo-stream.html")
    } else {
      await respondToSubmissions(page, `<turbo-frame id="destination"><h2>Newer result</h2></turbo-frame>`, 200)
    }
    await submitForm(page, formId)
    await expect(page.locator("#destination")).toHaveText("Newer result")

    await page.evaluate(() => window.finishResponse())
    await expect(page.locator("#source-a")).toHaveText("Content missing")
    await expect(page.locator("#destination")).toHaveText("Newer result")
    await expect.poll(() => pageErrors.get(page).splice(0).length).toEqual(1)
  })
}

async function respondToSubmissions(page, body, status, contentType = "text/html") {
  await page.route("**/frames/form_submission_target.html?*", (route) => {
    return route.fulfill({ status, contentType, body })
  })
}

async function holdResponseHTML(page) {
  await page.evaluate(() => {
    window.frameFormEvents = []
    addEventListener("turbo:before-fetch-response", ({ detail: { fetchResponse } }) => {
      const { responseHTML } = fetchResponse
      const held = new Promise((resolve) => window.finishResponse = () => resolve(responseHTML))
      Object.defineProperty(fetchResponse, "responseHTML", { value: held })
    }, { once: true })
  })
}

async function holdRequests(page, count = 1, pattern = "**/frames/form_submission_target.html?*") {
  const requests = []
  heldRequests.set(page, requests)
  let arrived
  const allArrived = new Promise((resolve) => arrived = resolve)
  await page.route(pattern, async (route) => {
    let release
    const gate = new Promise((resolve) => release = resolve)
    const request = route.request()
    const held = { request, release }
    held.finished = (async () => {
      await gate
      if (!request.failure()) await route.fallback()
    })()
    requests.push(held)
    if (requests.length === count) arrived()
    await held.finished
  })

  return { requests, arrived: allArrived }
}

async function submitForm(page, id) {
  await page.locator(`#${id}`).evaluate((form) => form.requestSubmit())
}

async function submissionAborted(page, id) {
  return page.evaluate((id) => window.frameFormSubmissions.get(id).fetchRequest.abortSignal.aborted, id)
}

async function submissionEnded(page, id) {
  await page.waitForFunction((id) => window.frameFormEvents.some(([type, formId]) => type === "turbo:submit-end" && formId === id), id)
}

async function deferConfirmation(page) {
  await page.locator("#form-a").evaluate((form) => form.setAttribute("data-turbo-confirm", "Continue?"))
  await page.evaluate(() => {
    const answer = new Promise((resolve) => window.answerConfirmation = resolve)
    window.Turbo.config.forms.confirm = async () => {
      window.confirmationAsked = true
      const result = await answer
      window.confirmationResolved = true
      return result
    }
  })
}
