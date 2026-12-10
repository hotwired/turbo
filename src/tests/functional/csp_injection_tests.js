import { expect, test } from "@playwright/test"

const flags = (page, ...names) => page.evaluate((names) => Object.fromEntries(names.map((name) => [name, window[name]])), names)

test("a full page load runs only the scripts carrying the page nonce", async ({ page }) => {
  await page.goto("/__turbo/csp_injection/destination")
  await expect.poll(() => page.evaluate(() => window.bodyTrustedRuns)).toEqual(1)

  expect(await flags(page, "headTrustedRuns", "headInjectedRan", "bodyInjectedRan", "bodyEmptyNonceRan")).toEqual({
    headTrustedRuns: 1,
    headInjectedRan: undefined,
    bodyInjectedRan: undefined,
    bodyEmptyNonceRan: undefined
  })
})

test("a Turbo visit does not run scripts the page's policy would block", async ({ page }) => {
  await visitDestination(page)

  expect(await flags(page, "headTrustedRuns", "headInjectedRan", "bodyInjectedRan", "bodyEmptyNonceRan")).toEqual({
    headTrustedRuns: 1,
    headInjectedRan: undefined,
    bodyInjectedRan: undefined,
    bodyEmptyNonceRan: undefined
  })
})

test("a restoration visit runs the trusted scripts again and still blocks the rest", async ({ page }) => {
  await visitDestination(page)
  await page.click("#source")
  await expect(page.locator("h1")).toHaveText("Source")
  await page.goBack()
  await expect(page.locator("h1")).toHaveText("Destination")

  await expect.poll(() => page.evaluate(() => window.bodyTrustedRuns)).toEqual(2)
  expect(await flags(page, "bodyInjectedRan", "bodyEmptyNonceRan")).toEqual({
    bodyInjectedRan: undefined,
    bodyEmptyNonceRan: undefined
  })
})

test("a restoration visit runs nonced scripts again without a csp-nonce meta tag", async ({ page }) => {
  await page.route("**/__turbo/csp_injection/**", async (route) => {
    const response = await route.fetch()
    const body = (await response.text()).replace(/<meta name="csp-nonce"[^>]*>/, "")
    await route.fulfill({ response, body })
  })
  await visitDestination(page)
  await page.click("#source")
  await expect(page.locator("h1")).toHaveText("Source")
  await page.goBack()
  await expect(page.locator("h1")).toHaveText("Destination")

  await expect.poll(() => page.evaluate(() => window.bodyTrustedRuns)).toEqual(2)
  expect(await page.evaluate(() => window.bodyInjectedRan)).toBeUndefined()
  await page.unrouteAll({ behavior: "wait" })
})

test("a frame render runs only its nonced scripts", async ({ page }) => {
  await page.goto("/__turbo/csp_injection/source")
  await page.waitForFunction(() => window.Turbo)
  await page.click("#frame-link")
  await expect(page.locator("#frame-loaded")).toBeVisible()

  await expect.poll(() => page.evaluate(() => window.frameTrustedRan)).toEqual(true)
  expect(await page.evaluate(() => window.frameInjectedRan)).toBeUndefined()
})

test("a stream runs only its nonced scripts", async ({ page }) => {
  await page.goto("/__turbo/csp_injection/source")
  await page.waitForFunction(() => window.Turbo)
  await page.click("#stream")
  await expect(page.locator("#streamed")).toBeVisible()

  await expect.poll(() => page.evaluate(() => window.streamTrustedRan)).toEqual(true)
  expect(await page.evaluate(() => window.streamInjectedRan)).toBeUndefined()
})

async function visitDestination(page) {
  await page.goto("/__turbo/csp_injection/source")
  await page.waitForFunction(() => window.Turbo)
  await page.evaluate(() => (window.visitSentinel = true))
  await page.click("#destination")
  await expect(page.locator("h1")).toHaveText("Destination")
  expect(await page.evaluate(() => window.visitSentinel)).toBe(true)
  await expect.poll(() => page.evaluate(() => window.bodyTrustedRuns)).toEqual(1)
}
