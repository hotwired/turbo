import { expect, test } from "@playwright/test"
import { cssClassIsDefined, getComputedStyle } from "../helpers/page"

test.beforeEach(async ({ page }) => {
  await page.goto("/src/tests/fixtures/stylesheets/left.html")
})

test("navigating removes unused dynamically tracked style elements", async ({ page }) => {
  const addedStyle = page.locator('style[id="added-style"]')
  const addedLink = page.locator('link[id="added-link"]')
  await expect(addedStyle).toBeAttached()
  await expect(addedLink).toBeAttached()

  await page.locator("#go-right").click()

  await expect(page.locator('link[rel=stylesheet][href="/src/tests/fixtures/stylesheets/common.css"]')).toBeAttached()
  await expect(page.locator('link[rel=stylesheet][href="/src/tests/fixtures/stylesheets/right.css"]')).toBeAttached()
  await expect(page.locator('link[rel=stylesheet][href="/src/tests/fixtures/stylesheets/left.css"]')).not.toBeAttached()
  expect(await getComputedStyle(page, "body", "backgroundColor")).toEqual("rgb(0, 128, 0)")
  expect(await getComputedStyle(page, "body", "color")).toEqual("rgb(0, 128, 0)")

  await expect(addedStyle).toBeAttached()
  await expect(addedLink).toBeAttached()

  expect(await cssClassIsDefined(page, "right")).toBeTruthy()
  expect(await cssClassIsDefined(page, "left")).not.toBeTruthy()
  expect(await getComputedStyle(page, "body", "marginLeft")).toEqual("0px")
  expect(await getComputedStyle(page, "body", "marginRight")).toEqual("20px")
})

test("a replacement dynamic stylesheet keeps its order relative to retained stylesheets", async ({ page }) => {
  await page.locator("#added-style, #added-link").evaluateAll((stylesheets) => {
    for (const stylesheet of stylesheets) stylesheet.remove()
  })
  await visitReplacement(page)

  expect(await getComputedStyle(page, "body", "backgroundColor")).toEqual("rgb(0, 0, 128)")
})

test("new stylesheets keep their relative order when an untracked stylesheet is added", async ({ page }) => {
  await prependStylesheetToReplacement(page, '<link rel="stylesheet" href="/src/tests/fixtures/stylesheets/left.css?new">')
  await visitReplacement(page)

  const stylesheets = page.locator('head link[rel="stylesheet"]')
  await expect(stylesheets.nth(2)).toHaveAttribute("href", /left\.css\?new$/)
  await expect(stylesheets.nth(3)).toHaveAttribute("href", /right\.css$/)
})

test("new stylesheets are appended when the destination reorders retained stylesheets", async ({ page }) => {
  await page.locator("#added-style").evaluate((style) => style.remove())
  const retainedStylesheet = await page.locator("#added-link").evaluate((element) => element.outerHTML)
  await prependStylesheetToReplacement(page, retainedStylesheet)
  await visitReplacement(page)

  await expect(page.locator('head link[rel="stylesheet"]').last()).toHaveAttribute("href", /right\.css$/)
})

test("new stylesheets are appended when inserting earlier would cross an omitted untracked stylesheet", async ({ page }) => {
  await visitReplacement(page)

  await expect(page.locator("#added-link")).toBeAttached()
  await expect(page.locator('head link[rel="stylesheet"]').last()).toHaveAttribute("href", /right\.css$/)
})

for (const preview of [false, true]) {
  test(`returning to a page preserves the stylesheet cascade ${preview ? "with" : "without"} a cached preview`, async ({ page }) => {
    await page.locator("#go-right").evaluate((link) => new Promise((resolve) => {
      document.addEventListener("turbo:load", () => resolve(), { once: true })
      link.click()
    }))

    if (!preview) await page.evaluate(() => window.Turbo.cache.clear())

    const renders = await page.evaluateHandle(() => {
      const previews = []
      document.addEventListener("turbo:render", () => {
        previews.push(document.documentElement.hasAttribute("data-turbo-preview"))
      })
      return previews
    })

    let releaseResponse
    const responseHeld = new Promise((resolve) => (releaseResponse = resolve))
    await page.route("**/stylesheets/left.html", async (route) => {
      await responseHeld
      if (!route.request().failure()) await route.continue()
    }, { times: 1 })

    try {
      await page.locator("#go-left").evaluate((link) => link.click())
      if (preview) await expect(page.locator("html[data-turbo-preview] h1")).toHaveText("Left")
    } finally {
      releaseResponse()
    }

    await expect.poll(() => renders.evaluate((previews) => previews)).toEqual(preview ? [true, false] : [false])
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(128, 0, 0)")
    await expect(page.locator('#added-style ~ link[href="/src/tests/fixtures/stylesheets/left.css"]')).toBeAttached()
    await renders.dispose()
  })
}

async function visitReplacement(page) {
  await page.evaluate(() => {
    window.visitCompleted = new Promise((resolve) => {
      document.addEventListener("turbo:load", () => resolve(true), { once: true })
    })
  })

  await page.locator("#go-replacement").click()

  expect(await page.evaluate(() => window.visitCompleted)).toEqual(true)
}

async function prependStylesheetToReplacement(page, stylesheet) {
  await page.route("**/stylesheets/replacement.html", async (route) => {
    const response = await route.fetch()
    const body = (await response.text()).replace("<link ", `${stylesheet}\n    <link `)
    await route.fulfill({ response, body })
  })
}
