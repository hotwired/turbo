import { expect, test } from "@playwright/test"
import { visitAction, withPathname } from "../helpers/page"

test("visiting a location inside the root", async ({ page }) => {
  await page.goto("/src/tests/fixtures/root/index.html")
  await page.click("#link-page-inside")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/root/page.html"))
  expect(await visitAction(page)).not.toEqual("load")
})

test("visiting the root itself", async ({ page }) => {
  await page.goto("/src/tests/fixtures/root/page.html")
  await page.click("#link-root")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/root/"))
  expect(await visitAction(page)).not.toEqual("load")
})

test("visiting a location outside the root", async ({ page }) => {
  await page.goto("/src/tests/fixtures/root/index.html")
  await page.click("#link-page-outside")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/one.html"))
  expect(await visitAction(page)).toEqual("load")
})

test("visiting a location outside the root having the root as a prefix", async ({ page }) => {
  await page.goto("/src/tests/fixtures/root/index.html")
  await page.click("#link-page-outside-prefix")

  await expect(page).toHaveURL(withPathname("/src/tests/fixtures/rootlet.html"))
  expect(await visitAction(page)).toEqual("load")
})

test("visiting the root with a query string uses Turbo Drive", async ({ page }) => {
  await page.goto("/src/tests/fixtures/root/page.html")
  await page.evaluate(() => {
    window.rootVisitSentinel = "kept"
    const link = document.getElementById("link-root")
    link.setAttribute("href", "/src/tests/fixtures/root?hello=World")
  })
  await page.click("#link-root")

  await expect(page).toHaveURL(/\/src\/tests\/fixtures\/root\/\?hello=World$/)
  expect(await visitAction(page)).not.toEqual("load")
  expect(await page.evaluate(() => window.rootVisitSentinel)).toEqual("kept")
})

test("visiting the root with an anchor uses Turbo Drive", async ({ page }) => {
  await page.route(/\/src\/tests\/fixtures\/root$/, (route) => {
    return route.fulfill({
      contentType: "text/html",
      body: `<!DOCTYPE html><html><head><meta charset="utf-8"><script src="/dist/turbo.es2017-umd.js" data-turbo-track="reload"></script><script src="/src/tests/fixtures/test.js"></script><meta name="turbo-root" content="/src/tests/fixtures/root"></head><body><h1 id="section">Root</h1></body></html>`
    })
  })

  await page.goto("/src/tests/fixtures/root/page.html")
  await page.evaluate(() => {
    window.rootVisitSentinel = "kept"
    const link = document.getElementById("link-root")
    link.setAttribute("href", "/src/tests/fixtures/root#section")
  })
  await page.click("#link-root")

  await expect(page).toHaveURL(/\/src\/tests\/fixtures\/root#section$/)
  expect(await visitAction(page)).not.toEqual("load")
  expect(await page.evaluate(() => window.rootVisitSentinel)).toEqual("kept")
})

test("submitting a frame form to the root with a query string renders inside the targeted frame", async ({ page }) => {
  await page.route(/\/src\/tests\/fixtures\/root\?/, (route) => {
    const hello = new URL(route.request().url()).searchParams.get("hello")
    return route.fulfill({
      contentType: "text/html",
      body: `<turbo-frame id="home-content">Hello ${hello}</turbo-frame>`
    })
  })

  await page.goto("/src/tests/fixtures/root/page.html")
  await page.evaluate(() => {
    window.rootFrameSentinel = "kept"
    document.body.insertAdjacentHTML("beforeend", `
      <turbo-frame id="home-form">
        <form id="root-query-form" action="/src/tests/fixtures/root?tab=1" method="get" data-turbo-frame="home-content">
          <input type="hidden" name="hello" value="World">
          <button type="submit">Submit</button>
        </form>
      </turbo-frame>
      <turbo-frame id="home-content">Initial</turbo-frame>
    `)
  })

  await page.click("#root-query-form button")

  await expect(page.locator("#home-content")).toHaveText("Hello World")
  expect(await page.evaluate(() => window.rootFrameSentinel)).toEqual("kept")
})

for (const [location, formMarkup] of [
  [
    "inside a frame",
    `<turbo-frame id="home-form">
      <form id="missing-content-form" action="/frame-target-outside-page" method="get" data-turbo-frame="home-content">
        <button type="submit">Submit</button>
      </form>
    </turbo-frame>`
  ],
  [
    "outside a frame",
    `<form id="missing-content-form" action="/frame-target-outside-page" method="get" data-turbo-frame="home-content">
      <button type="submit">Submit</button>
    </form>`
  ]
]) {
  test(`a form ${location} treats a turbo-root meta element without content as the origin root`, async ({ page }) => {
    await page.route(/\/frame-target-outside-page/, (route) => {
      return route.fulfill({
        contentType: "text/html",
        body: `<turbo-frame id="home-content">Updated</turbo-frame>`
      })
    })

    await page.goto("/src/tests/fixtures/root/page.html")
    await page.evaluate((formMarkup) => {
      window.rootFrameSentinel = "kept"
      const meta = document.querySelector('meta[name="turbo-root"]')
      meta.removeAttribute("content")
      document.body.insertAdjacentHTML("beforeend", `
        ${formMarkup}
        <turbo-frame id="home-content">Initial</turbo-frame>
      `)
    }, formMarkup)

    await page.click("#missing-content-form button")

    await expect(page.locator("#home-content")).toHaveText("Updated")
    expect(await page.evaluate(() => window.rootFrameSentinel)).toEqual("kept")
  })
}
