import { expect, test } from "@playwright/test"
import { withPathname } from "../helpers/page"

test.beforeEach(async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh_stream_action.html")
  await page.evaluate(() => {
    const { session } = window.Turbo
    const refresh = session.debouncedRefresh
    const debouncePeriod = session.pageRefreshDebouncePeriod
    window.refreshAttempts = []
    session.debouncedRefresh = function (...args) {
      const visitsBefore = window.visitLogs.length
      refresh.apply(this, args)
      window.refreshAttempts.push(window.visitLogs.length > visitsBefore)
    }
    session.pageRefreshDebouncePeriod = debouncePeriod
  })
})

test("test refreshing the page", async ({ page }) => {
  const content = page.locator("#content")
  await expect(content).toHaveText(/Hello/)

  await content.evaluate((content) => content.innerHTML = "")
  await expect(content).not.toHaveText(/Hello/)

  await page.click("#refresh button")

  await expect(content).toHaveText(/Hello/)
})

test("don't refresh the page on self-originated request ids", async ({ page }) => {
  const content = page.locator("#content")
  await expect(content).toHaveText(/Hello/)

  await content.evaluate((content) => content.innerHTML = "")
  await page.evaluate(() => { window.Turbo.session.recentRequests.add("123") })

  await page.locator("#request-id").evaluate((input) => input.value = "123")
  await page.click("#refresh button")

  await expectRefreshAttempts(page, false)
  await expect(content).not.toHaveText(/Hello/)
})

test("fetch injects a Turbo-Request-Id with a UID generated automatically", async ({ page }) => {
  const response1 = await fetchRequestId(page)
  const response2 = await fetchRequestId(page)

  expect(response1).not.toEqual(response2)

  for (const response of [response1, response2]) {
    expect(response).toMatch(/.+-.+-.+-.+/)
  }
})

test("debounces consecutive page refresh requests", async ({ page }) => {
  const content = page.locator("#content")
  const debouncePeriod = await page.evaluate(() => window.Turbo.session.pageRefreshDebouncePeriod)
  const now = new Date()
  await page.clock.install({ time: now })
  await page.clock.pauseAt(new Date(now.getTime() + 60_000))
  await content.evaluate((element) => { element.textContent = "Stale list" })

  await page.evaluate(() => window.Turbo.session.refresh(document.baseURI))
  await page.clock.runFor(debouncePeriod - 1)
  expect(await page.evaluate(() => window.refreshAttempts)).toEqual([])

  await page.evaluate(() => window.Turbo.session.refresh(document.baseURI))
  await page.clock.runFor(debouncePeriod - 1)
  expect(await page.evaluate(() => window.refreshAttempts)).toEqual([])

  await page.clock.runFor(1)
  await expectRefreshAttempts(page, true)
  await page.clock.resume()
  await expect(content).toContainText("Hello")
  await page.waitForFunction(() => !window.Turbo.navigator.currentVisit)

  await page.click("#refresh button")
  await expectRefreshAttempts(page, true, true)
})

test("debounced refresh of stale URL does not hijack new location navigated to", async ({ page }) => {
  const refresh = await holdNextRefresh(page)
  await page.click("#refresh button")
  await refresh.evaluate(({ received }) => received)
  await page.click("#regular-link")
  await expect(page.locator("h1")).toHaveText("One")
  await page.waitForFunction(() => !window.Turbo.navigator.currentVisit)

  await refresh.evaluate(({ resume }) => resume())
  await refresh.dispose()
  await expectRefreshAttempts(page, false)
  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
})

for (const arrivesEarly of [true, false]) {
  test(`refreshes once when a same-request stream arrives ${arrivesEarly ? "before" : "after"} a permanent frame renders`, async ({ page }) => {
    const frame = page.locator("#frame")
    const content = page.locator("#content")
    await pauseNextFrameRender(page)

    const route = await holdFrameSubmission(page)
    const requestId = route.request().headers()["x-turbo-request-id"]
    expect(requestId).toBeTruthy()
    try {
      if (arrivesEarly) {
        await refreshForRequest(page, requestId)
        await expectRefreshAttempts(page, false)
        await expect(content).toHaveText("Stale list")
      }
    } finally {
      await route.continue()
    }

    await page.waitForFunction(() => window.resumeFrameRender)
    await expect(content).toHaveText("Stale list")
    await frame.evaluate(async (frame) => {
      const loaded = new Promise((resolve) => frame.addEventListener("turbo:frame-load", resolve, { once: true }))
      window.resumeFrameRender()
      await loaded
    })
    if (!arrivesEarly) await refreshForRequest(page, requestId)

    const attempts = arrivesEarly ? [false, true] : [true]
    await expectRefreshAttempts(page, ...attempts)
    await expect(content).toContainText("Hello")
    await expect(frame).toContainText("Frame: Loaded")
    await page.waitForFunction(() => !window.Turbo.navigator.currentVisit)
    await content.evaluate((element) => { element.textContent = "After the refresh" })
    await refreshForRequest(page, requestId)
    await expectRefreshAttempts(page, ...attempts, false)
    await expect(content).toHaveText("After the refresh")
  })
}

test("refreshes the page and replaces an ordinary frame after its form redirects", async ({ page }) => {
  const frame = page.locator("#frame")
  await frame.evaluate((frame) => frame.removeAttribute("data-turbo-permanent"))

  const route = await holdFrameSubmission(page)
  const requestId = route.request().headers()["x-turbo-request-id"]
  await route.continue()
  expect(requestId).toBeTruthy()
  await expect(frame).toContainText("Frame: Loaded")

  await refreshForRequest(page, requestId)
  await expectRefreshAttempts(page, true)
  await expect(page.locator("#content")).toContainText("Hello")
  await expect(frame).toBeEmpty()
})

test("a delayed refresh from a frame submission leaves a newer frame navigation alone", async ({ page }) => {
  const frame = page.locator("#frame")
  await frame.evaluate((frame) => frame.removeAttribute("data-turbo-permanent"))
  const submission = await holdFrameSubmission(page)
  const requestId = submission.request().headers()["x-turbo-request-id"]
  await submission.continue()
  await expect(frame).toContainText("Frame: Loaded")

  let receiveNavigation
  const navigation = new Promise((resolve) => (receiveNavigation = resolve))
  await page.route("**/__turbo/next_frame", receiveNavigation)
  await frame.evaluate((frame) => { frame.src = "/__turbo/next_frame" })
  const route = await navigation
  await refreshForRequest(page, requestId)
  await expectRefreshAttempts(page, false)
  await route.fulfill({ contentType: "text/html", body: '<turbo-frame id="frame">Next frame</turbo-frame>' })

  await expect(frame).toHaveText("Next frame")
  await expect(page.locator("#content")).toHaveText("Stale list")
})

for (const abortVia of ["Turbo", "fetch options"]) {
  test(`a frame submission aborted via ${abortVia} before fetch keeps the previous save's refresh eligible`, async ({ page }) => {
    const frame = page.locator("#frame")
    const submission = await holdFrameSubmission(page)
    const requestId = submission.request().headers()["x-turbo-request-id"]
    await submission.continue()
    await expect(frame).toContainText("Frame: Loaded")

    await frame.evaluate(async (frame, abortVia) => {
      frame.insertAdjacentHTML("beforeend", '<form method="post" action="/__turbo/redirect"></form>')
      const form = frame.querySelector("form")
      const finished = new Promise((resolve) => form.addEventListener("turbo:submit-end", resolve, { once: true }))
      form.addEventListener("turbo:before-fetch-request", (event) => {
        event.preventDefault()
        if (abortVia === "Turbo") {
          frame.delegate.formSubmission.stop()
        } else {
          event.detail.fetchOptions.signal = AbortSignal.abort()
        }
        event.detail.resume()
      }, { once: true })
      form.requestSubmit()
      await finished
    }, abortVia)

    await refreshForRequest(page, requestId)
    await expectRefreshAttempts(page, true)
    await expect(page.locator("#content")).toContainText("Hello")
  })
}

test("a declined frame submission does not cancel a refresh from the previous save", async ({ page }) => {
  await pauseNextFrameRender(page)
  const route = await holdFrameSubmission(page)
  try {
    await refreshForRequest(page, route.request().headers()["x-turbo-request-id"])
    await expectRefreshAttempts(page, false)
  } finally {
    await route.continue()
  }

  const form = page.locator("#frame form")
  await page.waitForFunction(() => window.resumeFrameRender)
  await expect(form).not.toHaveAttribute("aria-busy", "true")
  await form.evaluate(async (form) => {
    await new Promise((resolve) => {
      window.Turbo.config.forms.confirm = () => {
        resolve()
        return false
      }
      form.setAttribute("data-turbo-confirm", "Save again?")
      form.requestSubmit()
    })
    window.resumeFrameRender()
  })

  await expectRefreshAttempts(page, false, true)
  await expect(page.locator("#content")).toContainText("Hello")
})

test("does not refresh the page after a failed frame submission", async ({ page }) => {
  const route = await holdFrameSubmission(page)
  const requestId = route.request().headers()["x-turbo-request-id"]
  try {
    await refreshForRequest(page, requestId)
    await expectRefreshAttempts(page, false)
    await expect(page.locator("#content")).toHaveText("Stale list")
  } finally {
    await route.fulfill({
      status: 422,
      contentType: "text/html",
      body: '<turbo-frame id="frame">Save failed</turbo-frame>'
    })
  }

  await expect(page.locator("#frame")).toHaveText("Save failed")
  await refreshForRequest(page, requestId)
  await expectRefreshAttempts(page, false, false)
  await expect(page.locator("#content")).toHaveText("Stale list")
})

test("a deferred frame refresh does not replace an unrelated page refresh", async ({ page }) => {
  await pauseNextFrameRender(page)
  const route = await holdFrameSubmission(page)
  try {
    await refreshForRequest(page, route.request().headers()["x-turbo-request-id"])
    await expectRefreshAttempts(page, false)
  } finally {
    await route.continue()
  }
  await page.waitForFunction(() => window.resumeFrameRender)
  await page.locator("#frame").evaluate((frame) => {
    frame.addEventListener("turbo:frame-load", () => {
      const replacement = document.createElement("turbo-frame")
      replacement.id = frame.id
      frame.replaceWith(replacement)
      window.Turbo.session.refresh(document.baseURI)
    }, { once: true })
    window.resumeFrameRender()
  })

  await expectRefreshAttempts(page, false, false, true)
  await expect(page.locator("#content")).toContainText("Hello")
})

test("a same-request refresh stays suppressed for a standalone Turbo.fetch", async ({ page }) => {
  const content = page.locator("#content")
  await content.evaluate((element) => { element.textContent = "Stale list" })
  await refreshForRequest(page, await fetchRequestId(page))
  await expectRefreshAttempts(page, false)
  await expect(content).toHaveText("Stale list")
})

function expectRefreshAttempts(page, ...attempts) {
  return expect.poll(() => page.evaluate(() => window.refreshAttempts)).toEqual(attempts)
}

function holdNextRefresh(page) {
  return page.evaluateHandle(() => {
    const { session } = window.Turbo
    const refresh = session.debouncedRefresh
    const debouncePeriod = session.pageRefreshDebouncePeriod
    let resume
    const received = new Promise((resolve) => {
      session.debouncedRefresh = function (...args) {
        session.debouncedRefresh = refresh
        session.pageRefreshDebouncePeriod = debouncePeriod
        resume = () => refresh.apply(this, args)
        resolve()
      }
    })
    session.pageRefreshDebouncePeriod = debouncePeriod
    return { received, resume: () => resume() }
  })
}

async function pauseNextFrameRender(page) {
  await page.locator("#frame").evaluate((frame) => {
    frame.addEventListener("turbo:before-frame-render", (event) => {
      event.preventDefault()
      window.resumeFrameRender = event.detail.resume
    }, { once: true })
  })
}

async function holdFrameSubmission(page) {
  await page.locator("#content").evaluate((element) => { element.textContent = "Stale list" })
  const frame = page.locator("#frame")
  await frame.evaluate((element) => {
    element.innerHTML = `
      <form action="/__turbo/redirect" method="post">
        <input type="hidden" name="path" value="/src/tests/fixtures/frames/frame.html">
        <button>Save</button>
      </form>`
  })

  let receivePost
  const post = new Promise((resolve) => (receivePost = resolve))
  await page.route("**/__turbo/redirect", receivePost)
  await frame.getByRole("button", { name: "Save" }).click()
  return post
}

async function refreshForRequest(page, requestId) {
  await page.evaluate((requestId) => {
    window.Turbo.renderStreamMessage(`<turbo-stream action="refresh" request-id="${requestId}"></turbo-stream>`)
  }, requestId)
}

async function fetchRequestId(page) {
  return await page.evaluate(async () => {
    const response = await window.Turbo.fetch("/__turbo/request_id_header")
    return response.text()
  })
}
