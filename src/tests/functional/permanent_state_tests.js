import { expect, test } from "@playwright/test"
import { nextBeat, nextEventNamed, readEventLogs } from "../helpers/page"

test.beforeEach(async ({ page }) => {
  await page.goto("/src/tests/fixtures/permanent_state.html")
  await readEventLogs(page)
})

test("keeps an iframe in a permanent element loaded", async ({ page }) => {
  test.skip(!(await canMoveElements(page)), "This browser cannot move elements while keeping their state")

  await markIframe(page, "#permanent-iframe")
  await visitDestination(page)

  expect(await iframeMark(page, "#permanent-iframe"), "keeps the iframe's document").toEqual("kept")
})

test("keeps a custom element that can move connected", async ({ page }) => {
  test.skip(!(await canMoveElements(page)), "This browser cannot move elements while keeping their state")

  await visitDestination(page)

  expect(await readLog(page, "permanent-movable-element")).not.toContain("permanent-movable-element: disconnected")
  expect(await readLog(page, "permanent-movable-element")).toContain("permanent-movable-element: moved")
})

test("disconnects and connects a custom element that cannot move once", async ({ page }) => {
  await visitDestination(page)

  expect(await readLog(page, "permanent-element")).toEqual([
    "permanent-element: disconnected",
    "permanent-element: connected"
  ])
})

test("disconnects and connects a custom element in a shadow root once", async ({ page }) => {
  await visitDestination(page)

  expect(await readLog(page, "shadow-logging-element")).toEqual([
    "shadow-logging-element: disconnected",
    "shadow-logging-element: connected"
  ])
})

test("adds a permanent element to the new page once", async ({ page }) => {
  await page.evaluate(() => {
    const element = document.getElementById("permanent-movable-element")
    window.permanentElementAdditions = 0
    new MutationObserver((records) => {
      for (const { addedNodes } of records) {
        if ([...addedNodes].includes(element)) window.permanentElementAdditions++
      }
    }).observe(document.documentElement, { childList: true, subtree: true })
  })

  await visitDestination(page)

  expect(await page.evaluate(() => window.permanentElementAdditions)).toEqual(1)
})

test("keeps a popover in a permanent element open", async ({ page }) => {
  test.skip(!(await canMoveElements(page)), "This browser cannot move elements while keeping their state")

  await page.locator("#permanent-popover").evaluate((popover) => popover.showPopover())
  await visitDestination(page)

  await expect(page.locator("#permanent-popover")).toBeVisible()
})

test("keeps a <turbo-stream-source> in a permanent element connected", async ({ page }) => {
  test.skip(!(await canMoveElements(page)), "This browser cannot move elements while keeping their state")

  await page.evaluate(() => (window.eventSourceLog.length = 0))
  await visitDestination(page)

  expect(await page.evaluate(() => window.eventSourceLog)).toEqual([])
})

test("keeps loading a permanent frame without requesting it again", async ({ page }) => {
  test.skip(!(await canMoveElements(page)), "This browser cannot move elements while keeping their state")

  const frameRequests = []
  let respondToFrame
  const frameResponse = new Promise((resolve) => (respondToFrame = resolve))
  await page.route("**/__turbo/delayed_response_body", async (route) => {
    frameRequests.push(route.request().url())
    await frameResponse
    await route.continue().catch(() => {})
  })
  await page.goto("/src/tests/fixtures/permanent_state.html")
  await expect.poll(() => frameRequests.length, "the frame starts loading").toEqual(1)

  await visitDestination(page)
  respondToFrame()
  await expect(page.locator("#frame h2")).toHaveText("Frame: Loaded")

  expect(frameRequests, "requests the loading frame once").toHaveLength(1)
})

test("keeps an iframe in a permanent element loaded when a frame navigates", async ({ page }) => {
  test.skip(!(await canMoveElements(page)), "This browser cannot move elements while keeping their state")

  await markIframe(page, "#permanent-iframe-in-frame")
  await page.click("#frame-link")
  await expect(page.locator("#frame-destination")).toBeVisible()
  await nextBeat()

  expect(await iframeMark(page, "#permanent-iframe-in-frame"), "keeps the iframe's document").toEqual("kept")
})

test("moves permanent elements to the new page without moveBefore", async ({ page }) => {
  await page.evaluate(() => {
    delete Element.prototype.moveBefore
    delete DocumentFragment.prototype.moveBefore
    delete Document.prototype.moveBefore
    document.getElementById("permanent-movable-element").mark = "kept"
  })

  await visitDestination(page)

  expect(await page.evaluate(() => document.getElementById("permanent-movable-element").mark)).toEqual("kept")
  expect(await readLog(page, "permanent-movable-element")).toEqual([
    "permanent-movable-element: disconnected",
    "permanent-movable-element: connected"
  ])
})

test("renders a frame in a shadow root while its permanent element has focus", async ({ page }) => {
  await page.evaluate(() => {
    const host = document.createElement("div")
    host.id = "shadow-frame-host"
    host.attachShadow({ mode: "open" }).innerHTML = `
      <turbo-frame id="navigable-frame">
        <div id="permanent-iframe-in-frame" data-turbo-permanent><input></div>
      </turbo-frame>
    `
    document.getElementById("navigable-frame").replaceWith(host)
    host.shadowRoot.querySelector("input").focus()
    host.shadowRoot.querySelector("turbo-frame").src = "/src/tests/fixtures/permanent_state_destination.html"
  })

  await expect(page.locator("#shadow-frame-host #frame-destination")).toBeVisible()
})

test("keeps nested permanent elements together", async ({ page }) => {
  await page.evaluate(() => {
    const nest = (body) => {
      const outer = body.querySelector("#permanent-popover")
      outer.innerHTML = `<span id="nested-permanent" data-turbo-permanent>Nested</span>`
    }
    nest(document.body)
    document.getElementById("nested-permanent").mark = "kept"
    addEventListener("turbo:before-render", ({ detail }) => nest(detail.newBody), { once: true })
  })
  await visitDestination(page)

  expect(await page.evaluate(() => document.getElementById("nested-permanent").mark)).toEqual("kept")

  await page.evaluate(() => window.Turbo.visit("/src/tests/fixtures/one.html"))
  await expect(page.locator("h1"), "visits a page without permanent elements").toHaveText("One")
  await page.evaluate(() => history.go(-2))
  await expect(page.locator("h1")).toHaveText("Permanent state")
  await expect(
    page.locator("#permanent-popover > #nested-permanent"),
    "restores the nested permanent element from the cache"
  ).toHaveText("Nested")
})

test("keeps permanent elements in the page during an asynchronous custom render", async ({ page }) => {
  await page.evaluate(() => {
    addEventListener("turbo:before-render", (event) => {
      const { render } = event.detail
      event.detail.render = async (currentElement, newElement) => {
        await new Promise((resolve) => (window.finishRendering = resolve))
        await render(currentElement, newElement)
      }
    }, { once: true })
  })

  await page.click("#destination-link")
  await page.waitForFunction(() => window.finishRendering)
  await expect(page.locator("body > #permanent-iframe")).toBeVisible()

  await page.evaluate(() => window.finishRendering())
  await expect(page.locator("h1")).toHaveText("Permanent state destination")
  await expect(page.locator("section > #permanent-iframe")).toBeVisible()
})

test("loads a permanent frame that connects during a preview", async ({ page }) => {
  let frameRequests = 0
  await page.route("**/__turbo/delayed_response_body", async (route) => {
    if (++frameRequests > 1) await route.continue()
  })
  await page.goto("/src/tests/fixtures/permanent_state.html")
  await expect.poll(() => frameRequests, "the frame starts loading").toEqual(1)

  await page.evaluate(() => window.Turbo.visit("/src/tests/fixtures/one.html"))
  await expect(page.locator("h1"), "caches the page before the frame receives a response").toHaveText("One")
  await page.evaluate(() => window.Turbo.visit("/src/tests/fixtures/permanent_state.html"))

  await expect(page.locator("#frame h2")).toHaveText("Frame: Loaded")
  expect(frameRequests, "requests the frame once after the preview").toEqual(2)
})

test("reconnects a closed <turbo-stream-source> in a permanent element", async ({ page }) => {
  await page.locator("#permanent-stream-source turbo-stream-source").evaluate((element) => {
    element.streamSource.close()
    window.eventSourceLog.length = 0
  })
  await visitDestination(page)

  const log = await page.evaluate(() => window.eventSourceLog)
  expect(log.filter((entry) => entry == "open")).toHaveLength(1)
})

test("keeps permanent elements in the page when rendering fails", async ({ page }) => {
  await page.evaluate(() => {
    addEventListener("turbo:before-render", (event) => {
      event.detail.render = () => {
        throw new Error("Rendering failed")
      }
    }, { once: true })
  })

  await page.click("#destination-link")
  await nextEventNamed(page, "turbo:before-render")
  await nextBeat()

  await expect(page.locator("h1")).toHaveText("Permanent state")
  await expect(page.locator("body > #permanent-iframe")).toBeVisible()
})

test("keeps the state of a held permanent element when rendering fails", async ({ page }) => {
  test.skip(!(await canMoveElements(page)), "This browser cannot move elements while keeping their state")

  await markIframe(page, "#permanent-iframe")
  await page.evaluate(() => {
    document.body.replaceWith = () => {
      throw new Error("Rendering failed")
    }
  })

  await page.click("#destination-link")
  await nextEventNamed(page, "turbo:before-render")
  await nextBeat()

  await expect(page.locator("body > #permanent-iframe"), "moves the element back").toBeVisible()
  expect(await iframeMark(page, "#permanent-iframe"), "keeps the iframe's document").toEqual("kept")
  await expect(page.locator("html > *"), "removes the holder").toHaveCount(2)
})

async function canMoveElements(page) {
  return page.evaluate(() => typeof Element.prototype.moveBefore == "function")
}

async function visitDestination(page) {
  await page.evaluate(() => (window.permanentStateLog.length = 0))
  await readEventLogs(page)
  await page.click("#destination-link")
  await expect(page.locator("h1")).toHaveText("Permanent state destination")
  await nextEventNamed(page, "turbo:load")
}

async function readLog(page, id) {
  const log = await page.evaluate(() => window.permanentStateLog)
  return log.filter((entry) => entry.startsWith(`${id}:`))
}

async function markIframe(page, selector) {
  await page.locator(selector).evaluate(async (iframe) => {
    if (iframe.contentDocument?.readyState != "complete" || iframe.contentWindow.location.href == "about:blank") {
      await new Promise((resolve) => iframe.addEventListener("load", resolve, { once: true }))
    }
    iframe.contentWindow.mark = "kept"
  })
}

function iframeMark(page, selector) {
  return page.locator(selector).evaluate((iframe) => iframe.contentWindow.mark ?? null)
}
