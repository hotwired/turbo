import { expect, test } from "@playwright/test"
import {
  clickWithoutScrolling,
  isScrolledToSelector,
  nextAttributeMutationNamed,
  nextBeat,
  nextBody,
  nextEventNamed,
  noNextEventNamed,
  pathname,
  pathnameForIFrame,
  readEventLogs,
  sleep,
  visitAction,
  willChangeBody,
  withHash,
  withPathname,
  withSearch,
  withSearchParam
} from "../helpers/page"

test.beforeEach(async ({ page }) => {
  await page.goto("/src/tests/fixtures/navigation.html")
  await readEventLogs(page)
})

test("navigating renders a progress bar until the next turbo:load", async ({ page }) => {
  await page.evaluate(() => window.Turbo.setProgressBarDelay(0))
  await page.click("#delayed-link")

  await expect(page.locator(".turbo-progress-bar"), "displays progress bar").toBeAttached()

  await nextEventNamed(page, "turbo:render")
  await expect(page.locator(".turbo-progress-bar"), "displays progress bar").toBeAttached()

  await nextEventNamed(page, "turbo:load")
  await expect(page.locator(".turbo-progress-bar"), "hides progress bar").not.toBeAttached()
})

test("navigating does not render a progress bar before expiring the delay", async ({ page }) => {
  await page.evaluate(() => window.Turbo.setProgressBarDelay(1000))
  await page.click("#same-origin-unannotated-link")

  await expect(page.locator(".turbo-progress-bar"), "does not show progress bar before delay").not.toBeAttached()
})

test("navigating does not render the progress bar of a cancelled visit", async ({ page }) => {
  await page.evaluate(() => window.Turbo.setProgressBarDelay(500))
  await page.click("#delayed-link")
  await nextEventNamed(page, "turbo:before-fetch-request")
  await page.click("#same-origin-unannotated-link")
  await nextEventNamed(page, "turbo:load")
  await sleep(600)

  await expect(page.locator(".turbo-progress-bar")).not.toBeAttached()
})

test("navigating hides the progress bar on failure", async ({ page }) => {
  await page.evaluate(() => window.Turbo.setProgressBarDelay(0))
  await page.click("#delayed-failure-link")

  await expect(page.locator(".turbo-progress-bar")).toBeAttached()
  await expect(page.locator(".turbo-progress-bar")).not.toBeAttached()
})

test("navigating reloads the page when the response body cannot be read", async ({ page }) => {
  await page.evaluate(() => {
    const link = document.createElement("a")
    link.id = "interrupted-response-link"
    link.href = "/__turbo/interrupted_response"
    link.textContent = "Interrupted response"
    document.body.append(link)
  })
  await page.click("#interrupted-response-link")

  await expect.poll(() => pathname(page.url())).toEqual("/__turbo/interrupted_response")
})

test("navigating reloads the page when an error response body cannot be read", async ({ page }) => {
  await page.evaluate(() => {
    const link = document.createElement("a")
    link.id = "interrupted-error-response-link"
    link.href = "/__turbo/interrupted_response?status=500"
    link.textContent = "Interrupted error response"
    document.body.append(link)
  })
  await page.click("#interrupted-error-response-link")

  await expect.poll(() => pathname(page.url())).toEqual("/__turbo/interrupted_response")
})

test("after loading the page", async ({ page }) => {
  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/navigation.html"))
  expect(await visitAction(page)).toEqual("load")
})

test("following a same-origin unannotated link", async ({ page }) => {
  await page.click("#same-origin-unannotated-link")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("advance")
  expect(
    await nextAttributeMutationNamed(page, "html", "aria-busy"),
    "sets [aria-busy] on the document element"
  ).toEqual(
    "true"
  )
  expect(
    await nextAttributeMutationNamed(page, "html", "aria-busy"),
    "removes [aria-busy] from the document element"
  ).toEqual(
    null
  )
})

test("following a same-origin unannotated custom element link", async ({ page }) => {
  await nextBeat()
  await page.evaluate(() => {
    const shadowRoot = document.querySelector("#custom-link-element")?.shadowRoot
    const link = shadowRoot?.querySelector("a")
    link?.click()
  })

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  await expect(page).toHaveURL(withSearch(""))
  expect(await visitAction(page)).toEqual("advance")
})

test("drive enabled; click an element in the shadow DOM wrapped by a link in the light DOM", async ({ page }) => {
  await page.click("#shadow-dom-drive-enabled span")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("advance")
})

test("drive disabled; click an element in the shadow DOM within data-turbo='false'", async ({ page }) => {
  await page.click("#shadow-dom-drive-disabled span")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("load")
})

test("drive enabled; click an element in the slot", async ({ page }) => {
  await page.click("#element-in-slot")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("advance")
})

test("drive disabled; click an element in the slot within data-turbo='false'", async ({ page }) => {
  await page.click("#element-in-slot-disabled")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("load")
})

test("drive disabled; click an element in the nested slot within data-turbo='false'", async ({ page }) => {
  await page.click("#element-in-nested-slot-disabled")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("load")
})

test("following a same-origin unannotated link with search params", async ({ page }) => {
  await page.click("#same-origin-unannotated-link-search-params")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  await expect(page).toHaveURL(withSearch("?key=value"))
  expect(await visitAction(page)).toEqual("advance")
})

test("following a same-origin unannotated form[method=GET]", async ({ page }) => {
  await page.click("#same-origin-unannotated-form button")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("advance")
})

test("following a same-origin data-turbo-method=get link", async ({ page }) => {
  await page.click("#same-origin-get-link-form")
  await nextEventNamed(page, "turbo:submit-start")
  await nextEventNamed(page, "turbo:submit-end")
  await nextEventNamed(page, "turbo:load")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/navigation.html"))
  await expect(page).toHaveURL(withSearchParam("a", "one"))
  await expect(page).toHaveURL(withSearchParam("b", "two"))
})

test("following a same-origin data-turbo-action=replace link", async ({ page }) => {
  await page.click("#same-origin-replace-link")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("replace")
})

test("following a same-origin GET form[data-turbo-action=replace]", async ({ page }) => {
  await page.click("#same-origin-replace-form-get button")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("replace")
})

test("following a same-origin GET form button[data-turbo-action=replace]", async ({ page }) => {
  await page.click("#same-origin-replace-form-submitter-get button")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("replace")
})

test("following a same-origin POST form[data-turbo-action=replace]", async ({ page }) => {
  await page.click("#same-origin-replace-form-post button")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("replace")
})

test("following a same-origin POST form button[data-turbo-action=replace]", async ({ page }) => {
  await page.click("#same-origin-replace-form-submitter-post button")
  await nextEventNamed(page, "turbo:load")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("replace")
})

test("following a POST form clears cache", async ({ page }) => {
  await page.evaluate(() => {
    const cachedElement = document.createElement("some-cached-element")
    document.body.appendChild(cachedElement)
  })

  await page.click("#form-post-submit")
  await nextBeat() // 301 redirect response
  await nextBeat() // 200 response
  await page.goBack()
  await expect(page.locator("some-cached-element")).not.toBeAttached()
})

test("following a same-origin POST link with data-turbo-action=replace", async ({ page }) => {
  await page.click("#same-origin-replace-post-link")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("replace")
})

test("following a same-origin data-turbo=false link", async ({ page }) => {
  await Promise.all([page.waitForEvent("load"), page.click("#same-origin-false-link")])
  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("load")
})

test("following a same-origin unannotated link inside a data-turbo=false container", async ({ page }) => {
  await Promise.all([page.waitForEvent("load"), page.click("#same-origin-unannotated-link-inside-false-container")])
  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("load")
})

test("following a same-origin data-turbo=true link inside a data-turbo=false container", async ({ page }) => {
  await page.click("#same-origin-true-link-inside-false-container")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("advance")
})

test("following a same-origin anchored link", async ({ page }) => {
  await page.click("#same-origin-anchored-link")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  await expect(page).toHaveURL(withHash("#element-id"))
  expect(await visitAction(page)).toEqual("advance")
  expect(await isScrolledToSelector(page, "#element-id")).toEqual(true)
})

test("following a same-origin link to a named anchor", async ({ page }) => {
  await page.click("#same-origin-anchored-link-named")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  await expect(page).toHaveURL(withHash("#named-anchor"))
  expect(await visitAction(page)).toEqual("advance")
  expect(await isScrolledToSelector(page, "[name=named-anchor]")).toEqual(true)
})

test("following a cross-origin unannotated link", async ({ page }) => {
  await page.click("#cross-origin-unannotated-link")

  await expect(page).toHaveURL("about:blank")
  expect(await visitAction(page)).toEqual("load")
})

test("following a same-origin [target] link", async ({ page }) => {
  const [popup] = await Promise.all([page.waitForEvent("popup"), page.click("#same-origin-targeted-link")])

  await expect(popup).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("load")
})

test("following a _self [target] link", async ({ page }) => {
  await page.click("#self-targeted-link")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("advance")
})

test("following an empty [target] link", async ({ page }) => {
  await page.click("#empty-target-link")
  await nextBody(page)

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("advance")
})

test("following a bare [target] link", async ({ page }) => {
  await page.click("#bare-target-link")
  await nextBody(page)

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("advance")
})

test("following a same-origin [download] link", async ({ page }) => {
  expect(
    await willChangeBody(page, async () => {
      await page.click("#same-origin-download-link")
      await nextBeat()
    })
  ).toEqual(false)
  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/navigation.html"))
  expect(await visitAction(page)).toEqual("load")
})

test("following a same-origin link inside an SVG element", async ({ page }) => {
  const link = page.locator("#same-origin-link-inside-svg-element")
  await link.focus()
  await page.keyboard.press("Enter")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  // A same-origin SVG link is visitable, so Turbo drives it like any other link.
  expect(await visitAction(page)).toEqual("advance")
})

test("following a cross-origin link inside an SVG element", async ({ page }) => {
  const link = page.locator("#cross-origin-link-inside-svg-element")
  await link.focus()
  await page.keyboard.press("Enter")

  await expect(page).toHaveURL("about:blank")
  expect(await visitAction(page)).toEqual("load")
})

test("following a same-origin SVG link", async ({ page }) => {
  await page.click("#same-origin-link-inside-svg-element")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  // A same-origin SVG link is visitable, so Turbo drives it like any other link.
  expect(await visitAction(page)).toEqual("advance")
})

test("following a same-origin SVG anchored link", async ({ page }) => {
  await page.click("#same-origin-anchored-svg-link")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/navigation.html"))
  await expect(page).toHaveURL(withHash("#main"))
  expect(await visitAction(page)).toEqual("load")
  expect(await isScrolledToSelector(page, "#main"), "scrolled to #main").toEqual(true)
})

test("clicking the back button", async ({ page }) => {
  await page.click("#same-origin-unannotated-link")
  await nextEventNamed(page, "turbo:load")
  await page.goBack()
  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/navigation.html"))
  expect(await visitAction(page)).toEqual("restore")
})

test("clicking the forward button", async ({ page }) => {
  await page.click("#same-origin-unannotated-link")
  await nextEventNamed(page, "turbo:load")
  await page.goBack()
  await page.goForward()
  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("restore")
})

test("form submissions that redirect to a different location have a default advance action", async ({ page }) => {
  await page.click("#redirect-submit")
  await nextEventNamed(page, "turbo:load")
  expect(await visitAction(page)).toEqual("advance")
})

test("form submissions that redirect to the current location have a default replace action", async ({ page }) => {
  await page.click("#refresh-submit")
  await nextEventNamed(page, "turbo:load")
  expect(await visitAction(page)).toEqual("replace")
})

test("link targeting a disabled turbo-frame navigates the page", async ({ page }) => {
  await page.click("#link-to-disabled-frame")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/frames/hello.html"))
})

test("skip link with hash-only path scrolls to the anchor without a visit", async ({ page }) => {
  expect(
    await willChangeBody(page, async () => {
      await page.click('a[href="#main"]')
    })
  ).not.toBeTruthy()

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/navigation.html"))
  await expect(page).toHaveURL(withHash("#main"))
  expect(await isScrolledToSelector(page, "#main"), "scrolled to #main").toEqual(true)
})

test("skip link with hash-only path moves focus and changes tab order", async ({ page }) => {
  await page.click('a[href="#main"]')
  await nextBeat()
  await page.press("#main", "Tab")

  await expect(page.locator("#ignored-link"), "skips interactive elements before #main").not.toBeFocused()
  await expect(page.locator("#main *:focus"), "moves focus inside #main").toBeFocused()
  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/navigation.html"))
  await expect(page).toHaveURL(withHash("#main"))
})

test("same-page anchored replace link assumes the intention was a refresh", async ({ page }) => {
  await page.click("#refresh-link")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/navigation.html"))
  await expect(page).toHaveURL(withHash("#main"))
  expect(await isScrolledToSelector(page, "#main"), "scrolled to #main").toEqual(true)
})

test("navigating back to anchored URL", async ({ page }) => {
  await clickWithoutScrolling(page, 'a[href="#main"]', { hasText: "Skip Link" })
  await nextBeat()

  await clickWithoutScrolling(page, "#same-origin-unannotated-link")
  await nextBody(page)
  await nextBeat()

  await page.goBack()
  await nextBody(page)

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/navigation.html"))
  await expect(page).toHaveURL(withHash("#main"))
  expect(await isScrolledToSelector(page, "#main"), "scrolled to #main").toEqual(true)
})

test("reusing a cached snapshot keeps document.body connected during rendering", async ({ page }) => {
  const bodyWasDisconnected = await page.evaluate(async () => {
    // Cached snapshots must stay detached so subsequent transitions never reuse the same body element.
    let bodyWasDisconnected = false
    const adoptNode = document.adoptNode
    document.adoptNode = function (node) {
      const adoptedNode = adoptNode.call(this, node)
      if (!document.body) bodyWasDisconnected = true
      return adoptedNode
    }

    const view = window.Turbo.session.view
    await view.cacheSnapshot()
    await view.renderPage(view.getCachedSnapshotForLocation(location))
    await view.renderPage(view.getCachedSnapshotForLocation(location))

    return bodyWasDisconnected
  })

  expect(bodyWasDisconnected, "keeps document.body connected").toEqual(false)
})

test("following a redirection", async ({ page }) => {
  await page.click("#redirection-link")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("replace")
  await expect(page.locator(".turbo-progress-bar")).not.toBeAttached()
})

for (const prefetch of [false, true]) {
  test(`a ${prefetch ? "prefetched " : ""}redirected visit resolves a relative frame src against the response URL`, async ({ page }) => {
    const targetPath = "/src/tests/fixtures/redirect_relative_frame.html"
    const requests = []
    page.on("request", request => {
      if (new URL(request.url()).pathname === targetPath) requests.push(request)
    })

    const link = page.locator("#redirect-relative-frame")
    if (prefetch) {
      const response = page.waitForResponse(response => new URL(response.url()).pathname === targetPath)
      await link.hover()
      const prefetchedResponse = await response
      await prefetchedResponse.finished()
      const headers = await prefetchedResponse.request().allHeaders()
      expect(headers["x-sec-purpose"]).toEqual("prefetch")
    } else {
      await link.evaluate(link => link.setAttribute("data-turbo-prefetch", "false"))
    }

    const frameRequest = page.waitForRequest(request => new URL(request.url()).pathname.endsWith("/frame.html"))
    await link.click()

    const requestedPath = new URL((await frameRequest).url()).pathname
    expect(requestedPath).toEqual("/src/tests/fixtures/frames/frame.html")
    await expect(page).toHaveURL(withPathname(targetPath))
    await expect(page.locator("#frame h2")).toHaveText("Frame: Loaded")
    expect(requests).toHaveLength(1)
  })
}

test("clicking the back button after redirection", async ({ page }) => {
  await page.click("#redirection-link")
  await nextBody(page)
  await page.goBack()
  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/navigation.html"))
  expect(await visitAction(page)).toEqual("restore")
})

test("same-page anchor visits do not trigger visit events", async ({ page }) => {
  const events = [
    "turbo:before-visit",
    "turbo:visit",
    "turbo:before-cache",
    "turbo:before-render",
    "turbo:render",
    "turbo:load"
  ]

  await page.evaluate(() => {
    window.anchorNavigation = new Promise(resolve => {
      addEventListener("hashchange", () => resolve(), { once: true })
    })
  })
  await page.click('a[href="#main"]')
  await page.evaluate(() => window.anchorNavigation)

  const emittedEvents = (await readEventLogs(page)).map(([name]) => name)
  for (const eventName of events) {
    expect(emittedEvents, `same-page links do not trigger ${eventName} events`).not.toContain(eventName)
  }
})

test("correct referrer header", async ({ page }) => {
  page.click("#headers-link")
  await nextEventNamed(page, "turbo:load")
  const pre = await page.textContent("pre")
  const headers = await JSON.parse(pre || "")
  expect(
    headers.referer,
    `referer header is correctly set`
  ).toEqual(
    "http://localhost:9000/src/tests/fixtures/navigation.html"
  )
})

test("double-clicking on a link", async ({ page }) => {
  await page.click("#delayed-link", { clickCount: 2 })
  await nextBeat()

  await nextEventNamed(page, "turbo:load")

  await expect(page).toHaveURL(withPathname("/__turbo/delayed_response"))
  expect(await visitAction(page)).toEqual("advance")
})

for (const redirected of [false, true]) {
  test(`reports the original request timing for a ${redirected ? "redirected" : "direct"} visit`, async ({ page }) => {
    const destination = "/src/tests/fixtures/one.html"
    const path = redirected ? `/__turbo/redirect?path=${destination}` : destination
    const start = new Date("2025-01-01T00:00:00Z").getTime()
    const finish = start + 500
    const redirectFinish = finish + 250

    await page.clock.setFixedTime(start)
    let requestIntercepted = false
    await page.route((url) => url.pathname === (redirected ? "/__turbo/redirect" : destination), async (route) => {
      requestIntercepted = true
      await page.clock.setFixedTime(finish)
      await route.continue()
    }, { times: 1 })

    await page.evaluate(({ path, redirected }) => {
      const { adapter } = window.Turbo.session
      const visitCompleted = adapter.visitCompleted
      window.completedVisitTimings = []
      adapter.visitCompleted = function (visit) {
        window.completedVisitTimings.push(visit.getTimingMetrics())
        visitCompleted.call(this, visit)
      }

      if (redirected) {
        let renders = 0
        addEventListener("turbo:before-render", (event) => {
          if (++renders === 2) {
            event.preventDefault()
            window.resumeRedirectRender = event.detail.resume
          }
        })
      }
      window.Turbo.visit(path)
    }, { path, redirected })

    if (redirected) {
      await page.waitForFunction(() => window.resumeRedirectRender)
      await page.clock.setFixedTime(redirectFinish)
      await page.evaluate(() => window.resumeRedirectRender())
    }

    const { url, timing } = await nextEventNamed(page, "turbo:load")
    expect(requestIntercepted).toBe(true)
    expect(new URL(url).pathname).toEqual(destination)
    const originalTiming = {
      visitStart: start,
      requestStart: start,
      requestEnd: finish,
      visitEnd: finish
    }
    const completedVisitTimings = await page.evaluate(() => window.completedVisitTimings)
    expect(timing).toEqual(originalTiming)
    expect(completedVisitTimings).toEqual(redirected ? [originalTiming, {
      visitStart: finish,
      requestStart: finish,
      requestEnd: finish,
      visitEnd: redirectFinish
    }] : [originalTiming])
  })
}

test("does not fire turbo:load twice after following a redirect", async ({ page }) => {
  await page.evaluate(() => {
    window.turboLoadCount = 0
    addEventListener("turbo:load", () => window.turboLoadCount++)
  })

  page.click("#redirection-link")

  await nextBeat() // 301 redirect response

  await nextBeat() // 200 response
  await nextBody(page)
  await nextEventNamed(page, "turbo:load")
  await nextBeat()

  expect(await page.evaluate(() => window.turboLoadCount)).toEqual(1)
})

test("navigating back whilst a visit is in-flight", async ({ page }) => {
  page.click("#delayed-link")
  await nextEventNamed(page, "turbo:before-render")
  await page.goBack()

  expect(
    await nextEventNamed(page, "turbo:visit"),
    "navigating back whilst a visit is in-flight starts a non-silent Visit"
  ).toBeTruthy()

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/navigation.html"))
  expect(await visitAction(page)).toEqual("restore")
})

test("ignores links with a [target] attribute that target an iframe with a matching [name]", async ({ page }) => {
  await page.click("#link-target-iframe")
  await nextBeat()
  await noNextEventNamed(page, "turbo:load")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/navigation.html"))
  expect(await pathnameForIFrame(page, "iframe")).toEqual("/src/tests/fixtures/one.html")
})

test("ignores links with a [target] attribute that targets an iframe with [name='']", async ({ page }) => {
  await page.click("#link-target-empty-name-iframe")
  await nextBeat()
  await noNextEventNamed(page, "turbo:load")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
})

test("ignores forms with a [target=_blank] attribute", async ({ page }) => {
  const [popup] = await Promise.all([page.waitForEvent("popup"), page.click("#form-target-blank button")])

  await expect(popup).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
})

test("ignores forms with a [target] attribute that targets an iframe with a matching [name]", async ({ page }) => {
  await page.click("#form-target-iframe button")
  await nextBeat()
  await noNextEventNamed(page, "turbo:load")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/navigation.html"))
  expect(await pathnameForIFrame(page, "iframe")).toEqual("/src/tests/fixtures/one.html")
})

test("ignores forms with a button[formtarget=_blank] attribute", async ({ page }) => {
  const [popup] = await Promise.all([page.waitForEvent("popup"), page.click("#button-formtarget-blank")])

  await expect(popup).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
})

test("ignores forms with a button[formtarget] attribute that targets an iframe with [name='']", async ({ page }) => {
  await page.click("#form-target-empty-name-iframe button")
  await nextBeat()
  await noNextEventNamed(page, "turbo:load")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
})

test("ignores forms with a button[formtarget] attribute that targets an iframe with a matching [name]", async ({
  page
}) => {
  await page.click("#button-formtarget-iframe")
  await nextBeat()
  await noNextEventNamed(page, "turbo:load")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/navigation.html"))
  expect(await pathnameForIFrame(page, "iframe")).toEqual("/src/tests/fixtures/one.html")
})

test("ignores forms with a [target] attribute that target an iframe with [name='']", async ({ page }) => {
  await page.click("#button-formtarget-empty-name-iframe")
  await nextBeat()
  await noNextEventNamed(page, "turbo:load")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
})
