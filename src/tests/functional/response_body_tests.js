import { expect, test } from "@playwright/test"
import { readFileSync } from "node:fs"

const frameHTML = readFileSync("src/tests/fixtures/frames/frame.html", "utf8")
const streamHTML = '<turbo-stream action="replace" target="held-form"><template><p id="saved">Saved</p></template></turbo-stream>'
const submitter = "#submits-with-form-input"

test.beforeEach(({ page }) => page.goto("/src/tests/fixtures/form.html"))

for (const options of [
  { method: "get" }, { status: 422 }, { status: 500 }, { inFrame: true }, { inFrame: true, status: 422 },
  { stream: true }, { stream: true, inFrame: true },
  { fails: true, inFrame: true, status: 422 }, { fails: true, inFrame: true, status: 422, stream: true }
]) {
  const { method = "post", status = 200, inFrame, stream, fails } = options
  test(`a ${inFrame ? "frame" : "Drive"} ${method.toUpperCase()} form finishes its ${status} ${stream ? "stream" : "HTML"}${fails ? " with a body read error" : " before rendering"}`, async ({ page }) => {
    const errors = []
    if (fails) page.on("pageerror", (error) => errors.push(error))
    const response = await holdResponse(page, options)
    await submitForm(page, response, options)
    await expect(page.locator(submitter)).toBeDisabled()
    await expect(page.locator(submitter)).toHaveValue("Saving...")
    await expect(page.locator("#held-form")).toHaveAttribute("aria-busy", "true")
    if (inFrame) await expect(page.locator("#frame")).toHaveAttribute("aria-busy", "true")
    expect(await page.evaluate(() => window.submissions)).toEqual([])

    if (fails) {
      await response.fail()
      await expect(page.locator(submitter)).toBeEnabled()
      await expect(page.locator("#frame")).not.toHaveAttribute("aria-busy")
    } else {
      await response.finish()
      await expect(page.locator(stream ? "#saved" : "#frame > h2")).toHaveText(stream ? "Saved" : "Frame: Loaded")
    }
    expect(await page.evaluate(() => window.submissions)).toEqual([{
      success: status < 400 && !fails, error: Boolean(fails), connected: true, disabled: false, value: "Save",
      formBusy: false, frameBusy: Boolean(inFrame)
    }])
    expect(await page.evaluate(() => window.renders)).toEqual(fails ? [] : [{ submissions: 1, formBusy: false, frameBusy: false }])
    expect(await response.details()).toMatchObject({ clones: 1 })
    if (inFrame && !stream && !fails) await expect.poll(response.details).toMatchObject({ rendered: true })
    expect(errors).toEqual([])
  })
}

test("an intercepted HTML form response leaves the body to the application", async ({ page }) => {
  const response = await holdResponse(page, { status: 422, intercept: true })
  await submitForm(page, response)
  await expect(page.locator(submitter)).toBeEnabled()
  expect(await page.evaluate(() => window.submissions)).toMatchObject([{ success: false }])
  await response.finish()
  expect(await response.details()).toMatchObject({ clones: 0, applicationRead: frameHTML })
  expect(await page.evaluate(() => window.renders)).toEqual([])
})

test("reusing a submitter while a stream is downloading discards the old stream", async ({ page }) => {
  const first = await holdResponse(page, { stream: true })
  const second = await holdResponse(page, { stream: true, path: "/held-second" })
  await submitForm(page, first, { stream: true })
  await page.locator(submitter).evaluate((input, url) => {
    input.form.action = url
    input.form.requestSubmit(input)
  }, second.url)
  await second.received()
  expect(await second.details()).toMatchObject({ commit: "Save" })
  await first.finish()
  await expect(page.locator(submitter)).toBeDisabled()
  await expect(page.locator(submitter)).toHaveValue("Saving...")
  await expect(page.locator("#saved")).not.toBeAttached()
  await second.finish()
  await expect(page.locator("#saved")).toHaveText("Saved")
  expect(await page.evaluate(() => window.renders)).toHaveLength(1)
})

test("resubmitting a frame form on submit-end discards the earlier HTML", async ({ page }) => {
  const first = await holdResponse(page)
  const second = await holdResponse(page, { path: "/held-second" })
  await submitForm(page, first, { inFrame: true, replacement: second.url })
  await first.finish()
  await second.received()
  await second.finish()
  await expect.poll(second.details).toMatchObject({ rendered: true })
  expect(await page.evaluate(() => window.renders)).toHaveLength(1)
})

for (const { status, cancel } of [{ status: 200 }, { status: 422 }, { status: 200, cancel: true }]) {
  test(`a frame clears busy ${cancel ? "on canceling" : "after reading"} a ${status} navigation response`, async ({ page }) => {
    const response = await holdResponse(page, { status })
    const frame = page.locator("#frame")
    await frame.evaluate((frame) => {
      frame.addEventListener("turbo:before-frame-render", () => { window.busyBeforeRender = frame.hasAttribute("busy") }, { once: true })
    })
    await navigateFrame(frame, response)
    await expect(frame).toHaveAttribute("busy")
    await expect(frame).toHaveAttribute("aria-busy", "true")
    if (cancel) {
      await frame.evaluate((frame) => { frame.disabled = true })
    } else {
      await response.finish()
      await expect(frame.locator("h2")).toHaveText("Frame: Loaded")
      expect(await page.evaluate(() => window.busyBeforeRender)).toBe(false)
    }
    await expect(frame).not.toHaveAttribute("busy")
    await expect(frame).not.toHaveAttribute("aria-busy")
  })
}

for (const formFirst of [true, false]) {
  test(`concurrent frame requests stay busy after the ${formFirst ? "form" : "navigation"} finishes`, async ({ page }) => {
    const navigation = await holdResponse(page)
    const submission = await holdResponse(page, { stream: true, path: "/held-form-response" })
    const frame = page.locator("#frame")
    await navigateFrame(frame, navigation)
    await submitForm(page, submission, { stream: true, inFrame: true })
    const [first, second] = formFirst ? [submission, navigation] : [navigation, submission]
    await first.finish()
    await expect(frame.locator(formFirst ? "#saved" : "h2")).toHaveText(formFirst ? "Saved" : "Frame: Loaded")
    await expect(frame).toHaveAttribute("aria-busy", "true")
    await second.finish()
    await expect(frame).not.toHaveAttribute("busy")
    await expect(frame).not.toHaveAttribute("aria-busy")
  })
}

async function navigateFrame(frame, response) {
  await frame.evaluate((frame, url) => { frame.src = url }, response.url)
  await response.received()
}

async function submitForm(page, response, { method = "post", stream = false, inFrame = false, replacement } = {}) {
  await page.locator(submitter).evaluate((input, { url, method, stream, inFrame, replacement }) => {
    const frame = inFrame ? document.getElementById("frame") : null
    const form = Object.assign(input.form, { id: "held-form", method, action: url })
    input.name = "commit"
    frame?.append(form)
    window.submissions = []
    window.renders = []
    const busy = () => ({ formBusy: form.hasAttribute("aria-busy"), frameBusy: frame?.hasAttribute("aria-busy") ?? false })
    document.addEventListener("turbo:submit-end", ({ detail }) => {
      if (detail.formSubmission.formElement !== form) return
      window.submissions.push({ success: detail.success, error: Boolean(detail.error), connected: form.isConnected, disabled: input.disabled, value: input.value, ...busy() })
      if (replacement && window.submissions.length === 1) {
        form.action = replacement
        form.requestSubmit(input)
      }
    })
    const event = stream ? "turbo:before-stream-render" : frame ? "turbo:before-frame-render" : "turbo:before-render"
    const target = frame && !stream ? frame : document
    target.addEventListener(event, () => window.renders.push({ submissions: window.submissions.length, ...busy() }))
    form.requestSubmit(input)
  }, { url: response.url, method, stream, inFrame, replacement })
  await response.received()
}

async function holdResponse(page, { status = 200, stream = false, path = "/held-response", intercept = false } = {}) {
  const handle = await page.evaluateHandle(({ status, stream, path, intercept }) => {
    let controller, decoded, commit, applicationRead, fetchResponse, renderedResponse
    let clones = 0
    const body = new ReadableStream({ start(value) { controller = value } })
    const contentType = stream ? "text/vnd.turbo-stream.html" : "text/html"
    const response = new Response(body, { status, headers: { "Content-Type": contentType } })
    const clone = response.clone.bind(response)
    response.clone = () => {
      clones++
      const copy = clone()
      const text = copy.text.bind(copy)
      copy.text = () => (decoded = text())
      return copy
    }
    const fetch = window.fetch
    window.fetch = (url, options) => {
      const location = new URL(url, document.baseURI)
      if (location.pathname !== path) return fetch(url, options)
      Object.defineProperty(response, "url", { value: location.href })
      commit = options.body?.get("commit")
      return Promise.resolve(response)
    }
    const received = new Promise((resolve) => {
      document.addEventListener("turbo:before-fetch-response", (event) => {
        if (event.detail.fetchResponse.response !== response) return
        fetchResponse = event.detail.fetchResponse
        if (intercept) {
          event.preventDefault()
          applicationRead = response.text()
        }
        requestAnimationFrame(resolve)
      })
    })
    document.addEventListener("turbo:frame-render", ({ detail }) => {
      if (detail.fetchResponse?.response === response) renderedResponse = detail.fetchResponse
    })
    return {
      received,
      async finish(html) {
        controller.enqueue(new TextEncoder().encode(html))
        controller.close()
        await decoded
        await new Promise(requestAnimationFrame)
      },
      fail() { controller.error(new TypeError("Response body interrupted")) },
      async details() { return { clones, commit, applicationRead: await applicationRead, rendered: !!renderedResponse && fetchResponse === renderedResponse } }
    }
  }, { status, stream, path, intercept })
  return {
    url: path,
    received: () => handle.evaluate(({ received }) => received),
    finish: () => handle.evaluate((response, html) => response.finish(html), stream ? streamHTML : frameHTML),
    fail: () => handle.evaluate(({ fail }) => fail()),
    details: () => handle.evaluate(({ details }) => details())
  }
}
