import { expect, test } from "@playwright/test"

test("activating scripts respects CSP nonces during a Turbo visit", async ({ page }) => {
  await page.goto("/__turbo/csp_nonce/source")
  await page.waitForFunction(() => window.Turbo)
  await page.evaluate(() => window.cspNavigationSentinel = true)
  await page.click("#next")

  await expect(page.locator("h1")).toHaveText("Destination")
  expect(await page.evaluate(() => window.cspNavigationSentinel)).toBe(true)
  await expect.poll(() => page.evaluate(() => window.activatedHeadNonce)).toEqual("turbo-test-nonce")
  await expect(page.locator("#head-nonce-script")).toHaveJSProperty("nonce", "turbo-test-nonce")
  await expect.poll(() => page.evaluate(() => window.activatedBodyNonce)).toEqual("explicit-test-nonce")
  await expect(page.locator("#body-nonce-script")).toHaveJSProperty("nonce", "explicit-test-nonce")
  expect(await page.evaluate(() => window.skippedScriptExecuted)).toBeUndefined()
})

test("activating stream scripts respects CSP nonces", async ({ page }) => {
  await page.goto("/__turbo/csp_nonce/source")
  await page.waitForFunction(() => window.Turbo)
  await page.evaluate(() => {
    addEventListener("turbo:before-stream-render", (event) => {
      const script = event.target.templateElement.content.querySelector("script")
      window.streamNonceAttribute = script.getAttribute("nonce")
    }, { once: true })
    window.Turbo.renderStreamMessage(`
      <turbo-stream action="append" target="next">
        <template>
          <script id="stream-nonce-script">
            window.activatedStreamNonce = document.currentScript.nonce
          </script>
        </template>
      </turbo-stream>
    `)
  })

  await expect.poll(() => page.evaluate(() => window.activatedStreamNonce)).toEqual("turbo-test-nonce")
  await expect(page.locator("#stream-nonce-script")).toHaveJSProperty("nonce", "turbo-test-nonce")
  expect(await page.evaluate(() => window.streamNonceAttribute)).toEqual("turbo-test-nonce")
})
