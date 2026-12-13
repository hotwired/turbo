import { test, expect } from "@playwright/test"
import {
  listenForEventOnTarget,
  nextEventNamed,
  nextEventOnTarget,
  noNextEventOnTarget,
  noNextEventNamed,
  getSearchParam,
  readEventLogs,
  refreshWithStream,
  willChangeBody,
  withPathname
} from "../helpers/page"

test("renders a page refresh with morphing", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await page.click("#form-submit")
  await nextEventNamed(page, "turbo:before-render", { renderMethod: "morph" })
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })
})

test("does not throw when a saved focus id matches a non-input element after morphing", async ({ page }) => {
  let requestCount = 0
  const pageErrors = []

  page.on("pageerror", (error) => pageErrors.push(error))
  await page.route("**/src/tests/fixtures/page_refresh_focus.html", async (route) => {
    requestCount += 1

    if (requestCount === 1) {
      await route.continue()
    } else {
      const response = await route.fetch()
      const body = await response.text()

      await route.fulfill({
        response,
        body: body.replace(`<input id="title">`, `<div id="title">Saved</div>`)
      })
    }
  })

  await page.goto("/src/tests/fixtures/page_refresh_focus.html")
  await page.locator("#title").fill("Morph me")
  await refreshWithStream(page)

  await expect(page.locator("#title")).toHaveText("Saved")
  expect(pageErrors).toEqual([])
})

test("async page refresh with turbo-stream", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await expect(page.locator("#title")).toHaveText("Page to be refreshed")

  await page.evaluate(() => document.querySelector("#title").innerText = "Updated")
  await expect(page.locator("#title")).toHaveText("Updated")
  await refreshWithStream(page)

  await expect(page.locator("#title")).not.toHaveText("Updated")
  await expect(page.locator("#title")).toHaveText("Page to be refreshed")
  expect(await noNextEventNamed(page, "turbo:before-cache")).toBeTruthy()
})

test("async page refresh with turbo-stream sequentially initiate Visits", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")
  await refreshWithStream(page)
  await nextEventNamed(page, "turbo:morph")
  await nextEventNamed(page, "turbo:load")

  await refreshWithStream(page)
  await nextEventNamed(page, "turbo:morph")
  await nextEventNamed(page, "turbo:load")
})

test("async page refresh with turbo-stream does not interrupt an initiated Visit", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")
  await page.click("#delayed_link")
  await refreshWithStream(page)

  await expect(page.locator("h1")).toHaveText("One")
})

test("dispatches a turbo:before-morph-element and turbo:morph-element event for each morphed element", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")
  await page.fill("#form-text", "Morph me")
  await page.click("#form-submit")

  await nextEventOnTarget(page, "form-text", "turbo:before-morph-element")
  await nextEventOnTarget(page, "form-text", "turbo:morph-element")
})

test("preventing a turbo:before-morph-element prevents the morph", async ({ page }) => {
  const input = await page.locator("#form-text")
  const submit = await page.locator("#form-submit")

  await page.goto("/src/tests/fixtures/page_refresh.html")
  await input.evaluate((input) => input.addEventListener("turbo:before-morph-element", (event) => event.preventDefault()))
  await input.fill("Morph me")
  await submit.click()

  await nextEventOnTarget(page, "form-text", "turbo:before-morph-element")
  await noNextEventOnTarget(page, "form-text", "turbo:morph-element")

  await expect(input).toHaveValue("Morph me")
})

test("turbo:morph-element Stimulus listeners can handle morphing", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await expect(page.locator("#test-output")).toHaveText("connected")

  await page.fill("#form-text", "Ignore me")
  await page.click("#form-submit")

  await expect(page.locator("#form-text")).toHaveValue("")
  await expect(page.locator("#test-output")).toHaveText("connected")
})

test("turbo:before-morph-attribute Stimulus listeners can handle morphing attributes", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")
  const controller = page.locator("#stimulus-controller")
  const input = controller.locator("input")

  await expect(page.locator("#test-output")).toHaveText("connected")

  await input.fill("controller state")
  await page.fill("#form-text", "Ignore me")
  await page.click("#form-submit")

  const { mutationType } = await nextEventOnTarget(page, "stimulus-controller", "turbo:before-morph-attribute", { attributeName: "data-test-state-value" })

  await expect(mutationType).toEqual("remove")
  await expect(controller).toHaveAttribute("data-test-state-value", "controller state")
  await expect(page.locator("#form-text")).toHaveValue("")
  await expect(page.locator("#test-output")).toHaveText("connected")
})

test("page refreshes close a modal dialog that the new page renders closed", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")
  const dialog = page.locator("#modal-dialog")
  await listenForEventOnTarget(page, "modal-dialog", "close")
  await dialog.evaluate((dialog) => dialog.showModal())
  await expect(dialog).toBeVisible()

  await refreshWithStream(page)

  await nextEventOnTarget(page, "modal-dialog", "close")
  await expect(dialog).toBeHidden()
  await expect(page.locator(":modal")).toHaveCount(0)
})

test("page refreshes cause a reload when assets change", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await page.click("#add-new-assets")
  await expect(page.locator("#new-stylesheet")).toHaveCount(1)
  await Promise.all([page.waitForEvent("load"), page.click("#form-submit")])
  await expect(page.locator("#new-stylesheet")).toHaveCount(0)
})

test("reloading when assets change uses the response URL of a prior redirect", async ({ page }) => {
  const destinations = []

  page.on("request", (request) => {
    const path = new URL(request.url()).pathname

    if (path === "/__turbo/redirect") {
      destinations.push("redirect")
    } else if (path === "/src/tests/fixtures/link_redirect_target.html") {
      destinations.push("target")
    }
  })

  await page.goto("/src/tests/fixtures/link_redirect.html")
  await page.click("#indirect")

  await page.waitForURL("/src/tests/fixtures/link_redirect_target.html")

  expect(destinations, "redirects once and reloads the destination once").toEqual(["redirect", "target", "target"])
})

test("renders a page refresh with morphing when the paths are the same but search params are different", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await page.click("#replace-link")
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })
})

test("renders a page refresh with morphing when the GET form paths are the same but search params are different", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  const input = page.locator("form[method=get] input[name=query]")

  await input.fill("Search")
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })

  await expect(input).toBeFocused()
  expect(getSearchParam(page.url(), "query")).toEqual("Search")

  await input.press("?")
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })

  await expect(input).toBeFocused()
  expect(getSearchParam(page.url(), "query")).toEqual("Search?")
})

test("doesn't morph when the turbo-refresh-method meta tag is not 'morph'", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh_replace.html")

  await page.click("#form-submit")
  expect(await noNextEventNamed(page, "turbo:render", { renderMethod: "morph" })).toBeTruthy()
})

test("doesn't morph when the navigation doesn't go to the same URL", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await page.click("#link")
  await expect(page.locator("h1")).toHaveText("One")

  expect(await noNextEventNamed(page, "turbo:render", { renderMethod: "morph" })).toBeTruthy()
})

test("uses morphing to only update remote frames marked with refresh='morph'", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await page.click("#form-submit")
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })

  // Only the frame marked with refresh="morph" uses morphing
  expect(await nextEventOnTarget(page, "refresh-morph", "turbo:before-frame-morph")).toBeTruthy()
  expect(await noNextEventOnTarget(page, "refresh-reload", "turbo:before-frame-morph")).toBeTruthy()

  await expect(page.locator("#refresh-morph")).toHaveText("Loaded morphed frame")

  // Regular turbo-frames also gets reloaded since their complete attribute is removed
  await expect(page.locator("#refresh-reload")).toHaveText("Loaded reloadable frame")
})

test("overrides the meta value to render with replace when the Turbo Stream has [method=replace] attribute", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", `<turbo-stream action="refresh" method="replace"></turbo-stream>`))
  await nextEventNamed(page, "turbo:render", { renderMethod: "replace" })
})

test("don't refresh frames contained in [data-turbo-permanent] elements", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  // Set the frame's text since the final assertion cannot be noNextEventOnTarget as that is passing even when the frame reloads.
  const frame = page.locator("#remote-permanent-frame")
  await frame.evaluate((frame) => frame.textContent = "Frame to be preserved")

  await page.click("#form-submit")
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })

  await expect(page.locator("#remote-permanent-frame")).toHaveText("Frame to be preserved")
})

test("frames marked with refresh='morph' are excluded from full page morphing", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await page.evaluate(() => document.getElementById("refresh-morph").setAttribute("data-modified", "true"))

  await page.click("#form-submit")
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })

  await expect(page.locator("#refresh-morph")).toHaveAttribute("data-modified", "true")
  await expect(page.locator("#refresh-morph")).toHaveText("Loaded morphed frame")
})

test("navigated frames without refresh attribute are reset after morphing", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await page.click("#refresh-after-navigation-link")

  await expect(
    page.locator("#refresh-after-navigation-content"),
    "navigates theframe"
  ).toBeAttached()

  await page.click("#form-submit")

  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })

  await expect(
    page.locator("#refresh-after-navigation-link"),
    "resets the frame"
  ).toBeAttached()

  await expect(
    page.locator("#refresh-after-navigation-content"),
    "does not reload the frame"
  ).not.toBeAttached()
})

test("frames with refresh='morph' are preserved when missing from new content", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await page.evaluate(() => {
    const frame = document.getElementById("refresh-morph")
    frame.id = "missing-frame" // Change ID so to simulate a removed frame
  })

  await page.click("#form-submit")
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })

  await expect(page.locator("#missing-frame"), "the frame is preserved").toBeAttached()
})

test("it preserves the scroll position when the turbo-refresh-scroll meta tag is 'preserve'", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await page.evaluate(() => window.scrollTo(10, 10))
  await assertPageScroll(page, 10, 10)

  // not using page.locator("#form-submit").click() because it can reset the scroll position
  await page.evaluate(() => document.getElementById("form-submit")?.click())
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })

  await assertPageScroll(page, 10, 10)
})

test("overrides the meta value to reset the scroll position when the Turbo Stream has [scroll=reset] attribute", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await page.evaluate(() => window.scrollTo(10, 10))
  await assertPageScroll(page, 10, 10)

  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", `<turbo-stream action="refresh" scroll="reset"></turbo-stream>`))
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })

  await assertPageScroll(page, 0, 0)
})

test("it does not preserve the scroll position on regular 'advance' navigations, despite of using a 'preserve' option", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await page.evaluate(() => window.scrollTo(10, 10))
  await assertPageScroll(page, 10, 10)

  await page.evaluate(() => document.getElementById("reload-link").click())
  await nextEventNamed(page, "turbo:render", { renderMethod: "replace" })

  await assertPageScroll(page, 0, 0)
})

test("it resets the scroll position when the turbo-refresh-scroll meta tag is 'reset'", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh_scroll_reset.html")

  await page.evaluate(() => window.scrollTo(10, 10))
  await assertPageScroll(page, 10, 10)

  // not using page.locator("#form-submit").click() because it can reset the scroll position
  await page.evaluate(() => document.getElementById("form-submit")?.click())
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })

  await assertPageScroll(page, 0, 0)
})

test("it preserves the scroll position when visiting another page with the scroll: 'preserve' option", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await page.evaluate(() => window.scrollTo(10, 10))
  await assertPageScroll(page, 10, 10)

  await page.evaluate(() => window.Turbo.visit("/src/tests/fixtures/page_refresh_scroll_reset.html", { scroll: "preserve" }))
  await nextEventNamed(page, "turbo:render", { renderMethod: "replace" })

  await expect(page).toHaveURL(/page_refresh_scroll_reset\.html$/)
  await assertPageScroll(page, 10, 10)
})

test("it preserves the scroll position on a page refresh with the scroll: 'preserve' option, despite the turbo-refresh-scroll meta tag being 'reset'", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh_scroll_reset.html")

  await page.evaluate(() => window.scrollTo(10, 10))
  await assertPageScroll(page, 10, 10)

  await page.evaluate(() => window.Turbo.visit(window.location.href, { action: "replace", scroll: "preserve" }))
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })

  await assertPageScroll(page, 10, 10)
})

test("it resets the scroll position on a page refresh with the scroll: 'reset' option, despite the turbo-refresh-scroll meta tag being 'preserve'", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await page.evaluate(() => window.scrollTo(10, 10))
  await assertPageScroll(page, 10, 10)

  await page.evaluate(() => window.Turbo.visit(window.location.href, { action: "replace", scroll: "reset" }))
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })

  await assertPageScroll(page, 0, 0)
})

test("it preserves focus across morphs", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  const input = await page.locator("#form input[type=text]")

  await input.fill("Preserve me")
  await input.press("Enter")
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })

  await expect(input).toBeFocused()
  await expect(input).toHaveValue("Preserve me")
})

test("it preserves focus and the [data-turbo-permanent] element's value across morphs", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  const input = await page.locator("#form input[type=text]")

  await input.evaluate((element) => element.setAttribute("data-turbo-permanent", ""))
  await input.fill("Preserve me")
  await input.press("Enter")
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })

  await expect(input).toBeFocused()
  await expect(input).toHaveValue("Preserve me")
})

test("it preserves data-turbo-permanent elements", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await page.evaluate(() => {
    const element = document.getElementById("preserve-me")
    element.textContent = "Preserve me, I have a family!"
  })

  await expect(page.locator("#preserve-me")).toHaveText("Preserve me, I have a family!")

  await page.click("#form-submit")
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })

  await expect(page.locator("#preserve-me")).toHaveText("Preserve me, I have a family!")
})

test("it preserves data-turbo-permanent elements that don't match when their ids do", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await page.evaluate(() => {
    const element = document.getElementById("preserve-me")

    element.textContent = "Preserve me, I have a family!"
    document.getElementById("container").append(element)
  })

  await expect(page.locator("#preserve-me")).toHaveText("Preserve me, I have a family!")

  await page.click("#form-submit")
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })

  await expect(page.locator("#preserve-me")).toHaveText("Preserve me, I have a family!")
})

test("it preserves data-turbo-permanent children", async ({ page }) => {
  await page.goto("/src/tests/fixtures/permanent_children.html")

  await page.evaluate(() => {
    // simulate result of client-side drag-and-drop reordering
    document.getElementById("first-li").before(document.getElementById("second-li"))

    // set state of data-turbo-permanent checkbox
    document.getElementById("second-checkbox").checked = true
  })

  // morph page back to original li ordering
  await page.click("#form-submit")
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })

  // data-turbo-permanent checkbox should still be checked
  await expect(
    page.locator("#second-checkbox:checked"),
    "retains state of data-turbo-permanent child"
  ).toBeAttached()
})

test("renders unprocessable content responses with morphing", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")

  await page.click("#reject form.unprocessable_content input[type=submit]")
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })

  const title = page.locator("h1")
  await expect(title, "renders the response HTML").toHaveText("Unprocessable Content")
  await expect(page.locator("#frame form.reject"), "replaces entire page").not.toBeAttached()
})

test("doesn't render previews when morphing", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")
  await nextEventNamed(page, "turbo:load")

  await page.click("#link")
  await nextEventNamed(page, "turbo:load")
  await page.click("#page-refresh-link")
  await nextEventNamed(page, "turbo:load")
  await page.click("#refresh-link")
  await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })
  expect(await noNextEventNamed(page, "turbo:render", { renderMethod: "morph" })).toBeTruthy()

  const title = page.locator("h1")
  await expect(title).toHaveText("Page to be refreshed")
})

const promotedPath = "/__turbo/page-refresh/promoted"

for (const { label, action, target } of [
  { label: "link with data-turbo-action=advance", action: "advance", target: "link" },
  { label: "frame with data-turbo-action=advance", action: "advance", target: "frame" },
  { label: "link with data-turbo-action=replace", action: "replace", target: "link" },
  { label: "frame with data-turbo-action=replace", action: "replace", target: "frame" }
]) {
  test(`morphs a stream refresh after promoting a frame via ${label}`, async ({ page }) => {
    await page.goto("/src/tests/fixtures/page_refresh.html")
    await promoteRefreshFrame(page, { action, target })
    await expect(page.locator("#refresh-after-navigation-content")).toHaveText("Frame has been navigated")

    await page.evaluate(() => (document.getElementById("title").textContent = "Updated"))
    await assertRefreshMorphs(page)
    await expect(page.locator("#title")).toHaveText("Page to be refreshed")
  })
}

test("preserves morph meta tag and morphs after frame-only promotion without tracked assets", async ({ page }) => {
  await page.route(/\/(src\/tests\/fixtures\/page_refresh\.html|__turbo\/page-refresh\/promoted)$/, async (route) => {
    if (route.request().headers()["turbo-frame"]) return route.continue()
    const response = await route.fetch()
    const body = (await response.text()).replaceAll(' data-turbo-track="reload"', "")
    await route.fulfill({ response, body })
  })

  await page.goto("/src/tests/fixtures/page_refresh.html")
  await promoteRefreshFrame(page)
  await expect(page.locator('meta[name="turbo-refresh-method"]')).toHaveAttribute("content", "morph")

  await assertRefreshMorphs(page)
})

test("morphs a POST redirect back to the promoted URL and preserves page state", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")
  await promoteRefreshFrame(page)

  await page.evaluate(() => {
    window.scrollTo(10, 10)
    document.getElementById("preserve-me").textContent = "Preserve me, I have a family!"
  })
  await assertPageScroll(page, 10, 10)

  await assertRefreshMorphs(page, () => page.evaluate(() => document.getElementById("form-submit")?.click()))
  expect(await nextEventOnTarget(page, "refresh-morph", "turbo:before-frame-morph")).toBeTruthy()
  await expect(page.locator("#preserve-me")).toHaveText("Preserve me, I have a family!")
  await assertPageScroll(page, 10, 10)
})

test("replaces instead of morphing when returning to the original path after frame promotion", async ({ page }) => {
  await page.goto("/src/tests/fixtures/page_refresh.html")
  await promoteRefreshFrame(page)

  const bodyChanged = await willChangeBody(page, async () => {
    await readEventLogs(page)
    await page.click("#refresh-link")
    await nextEventNamed(page, "turbo:render", { renderMethod: "replace" })
    await nextEventNamed(page, "turbo:load")
  })
  expect(bodyChanged).toEqual(true)
  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/page_refresh.html"))
})

async function assertRefreshMorphs(page, trigger = () => refreshWithStream(page)) {
  const bodyChanged = await willChangeBody(page, async () => {
    await readEventLogs(page)
    await trigger()
    await nextEventNamed(page, "turbo:render", { renderMethod: "morph" })
    await nextEventNamed(page, "turbo:load")
  })
  expect(bodyChanged).toEqual(false)
}

async function promoteRefreshFrame(page, { action = "advance", target = "link", href = promotedPath } = {}) {
  await page.evaluate(
    ({ action, target, href }) => {
      const frame = document.getElementById("refresh-after-navigation")
      const link = document.getElementById("refresh-after-navigation-link")
      link.setAttribute("href", href)
      if (target === "frame") {
        frame.setAttribute("data-turbo-action", action)
      } else {
        link.setAttribute("data-turbo-action", action)
      }
    },
    { action, target, href }
  )

  await readEventLogs(page)
  await page.click("#refresh-after-navigation-link")
  await expect(page).toHaveURL(withPathname(href))
  await nextEventNamed(page, "turbo:load")
}

async function assertPageScroll(page, top, left) {
  const [scrollTop, scrollLeft] = await page.evaluate(() => {
    return [
      document.documentElement.scrollTop || document.body.scrollTop,
      document.documentElement.scrollLeft || document.body.scrollLeft
    ]
  })

  expect(scrollTop).toEqual(top)
  expect(scrollLeft).toEqual(left)
}
