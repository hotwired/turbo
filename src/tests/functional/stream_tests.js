import { expect, test } from "@playwright/test"
import {
  nextEventNamed,
  nextEventOnTarget,
  noNextEventOnTarget,
  readEventLogs
} from "../helpers/page"

test.beforeEach(async ({ page }) => {
  await page.goto("/src/tests/fixtures/stream.html")
  await readEventLogs(page)
})

test("receiving a stream message", async ({ page }) => {
  const messages = page.locator("#messages .message")

  await expect(messages).toHaveText(["First"])

  await page.click("#append-target button")

  await expect(messages).toHaveText(["First", "Hello world!"])
})

test("dispatches a turbo:before-stream-render event", async ({ page }) => {
  await page.click("#append-target button")
  await nextEventNamed(page, "turbo:submit-end")
  const [[type, { newStream }, target]] = await readEventLogs(page, 1)

  expect(type).toEqual("turbo:before-stream-render")
  expect(target).toEqual("a-turbo-stream")
  expect(newStream).toContain(`action="append"`)
  expect(newStream).toContain(`target="messages"`)
})

test("receiving a stream message with css selector target", async ({ page }) => {
  const messages2 = page.locator("#messages_2 .message")
  const messages3 = page.locator("#messages_3 .message")

  await expect(messages2).toHaveText(["Second"])
  await expect(messages3).toHaveText(["Third"])

  await page.click("#append-targets button")

  await expect(messages2).toHaveText(["Second", "Hello CSS!"])
  await expect(messages3).toHaveText(["Third", "Hello CSS!"])
})

test("receiving a message without a template", async ({ page }) => {
  await page.evaluate(() =>
    window.Turbo.renderStreamMessage(`
      <turbo-stream action="remove" target="messages"></turbo-stream>
    `)
  )

  await expect(page.locator("#messages"), "removes target element").not.toBeAttached()
})

test("receiving a message with a <script> element", async ({ page }) => {
  await page.evaluate(() =>
    window.Turbo.renderStreamMessage(`
      <turbo-stream action="append" target="messages">
        <template>
          <script>
            const messages = document.querySelector("#messages .message")
            messages.textContent = "Hello from script"
          </script>
        </template>
      </turbo-stream>
    `)
  )

  await expect(page.locator("#messages")).toHaveText("Hello from script")
})

test("overriding with custom StreamActions", async ({ page }) => {
  const html = "Rendered with Custom Action"

  await page.evaluate((html) => {
    const CustomActions = {
      customUpdate(newStream) {
        for (const target of newStream.targetElements) target.innerHTML = html
      }
    }

    addEventListener("turbo:before-stream-render", ({ target, detail }) => {
      const stream = target

      const defaultRender = detail.render
      detail.render = CustomActions[stream.action] || defaultRender
    })

    window.Turbo.renderStreamMessage(`
      <turbo-stream action="customUpdate" target="messages">
        <template></template>
      </turbo-stream>
    `)
  }, html)

  await expect(page.locator("#messages"), "evaluates custom StreamAction").toHaveText("Rendered with Custom Action")
})

test("receiving a stream message over SSE", async ({ page }) => {
  await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      "afterbegin",
      `<turbo-stream-source id="stream-source" src="/__turbo/messages"></turbo-stream-source>`
    )
  })

  const streamSource = page.locator("#stream-source")

  await expect(streamSource).toHaveJSProperty("streamSource.readyState", await page.evaluate(() => EventSource.OPEN))

  const messages = page.locator("#messages .message")

  await expect(messages).toHaveText(["First"])

  await page.click("#async button")

  await expect(messages).toHaveText(["First", "Hello world!"])

  const readyState = await streamSource.evaluate((element) => {
    element.remove()

    return element.streamSource.readyState
  })
  expect(readyState).toEqual(await page.evaluate(() => EventSource.CLOSED))

  await page.click("#async button")

  await expect(messages).toHaveText(["First", "Hello world!"])
})

test("receiving an update stream message preserves focus if the activeElement has an [id]", async ({ page }) => {
  await page.locator("input#container-element").focus()
  await page.evaluate(() => {
    window.Turbo.renderStreamMessage(`
      <turbo-stream action="update" target="container">
        <template><textarea id="container-element"></textarea></template>
      </turbo-stream>
    `)
  })

  await expect(page.locator("textarea#container-element:focus")).toBeFocused()
})

test("receiving a replace stream message preserves focus if the activeElement has an [id]", async ({ page }) => {
  await page.locator("input#container-element").focus()
  await page.evaluate(() => {
    window.Turbo.renderStreamMessage(`
      <turbo-stream action="replace" target="container-element">
        <template><textarea id="container-element"></textarea></template>
      </turbo-stream>
    `)
  })

  await expect(page.locator("textarea#container-element:focus")).toBeFocused()
})

test("receiving a remove stream message preserves focus blurs the activeElement", async ({ page }) => {
  await page.locator("#container-element").focus()
  await page.evaluate(() => {
    window.Turbo.renderStreamMessage(`
      <turbo-stream action="remove" target="container-element"></turbo-stream>
    `)
  })

  await expect(page.locator(":focus")).not.toBeAttached()
})

test("an unrelated stream message does not steal focus from a newly focused input", async ({ page }) => {
  const activeElementId = await page.evaluate(async () => {
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div id="modal" tabindex="-1"><input id="email"></div><span id="notification">Before</span>`
    )

    document.getElementById("modal").focus()
    window.Turbo.renderStreamMessage(`
      <turbo-stream action="update" target="notification">
        <template>After</template>
      </turbo-stream>
    `)
    document.getElementById("email").focus()

    await new Promise((resolve) => requestAnimationFrame(resolve))

    return document.activeElement.id
  })

  expect(activeElementId).toEqual("email")
  await expect(page.locator("#notification")).toHaveText("After")
})

test("replacing the focused input with another input with the same id restores focus", async ({ page }) => {
  const activeElementId = await page.evaluate(async () => {
    document.getElementById("container-element").focus()
    window.Turbo.renderStreamMessage(`
      <turbo-stream action="replace" target="container-element">
        <template><input id="container-element"></template>
      </turbo-stream>
    `)

    await new Promise((resolve) => requestAnimationFrame(resolve))

    return document.activeElement.id
  })

  expect(activeElementId).toEqual("container-element")
})

test("replacing the focused input after focus has moved elsewhere keeps the new target", async ({ page }) => {
  const activeElementId = await page.evaluate(async () => {
    document.body.insertAdjacentHTML("beforeend", `<input id="moved-focus">`)

    document.getElementById("container-element").focus()
    window.Turbo.renderStreamMessage(`
      <turbo-stream action="replace" target="container-element">
        <template><input id="container-element"></template>
      </turbo-stream>
    `)
    document.getElementById("moved-focus").focus()

    await new Promise((resolve) => requestAnimationFrame(resolve))

    return document.activeElement.id
  })

  expect(activeElementId).toEqual("moved-focus")
})

test("replacing the focused element does not focus or scroll to an earlier element with the same id", async ({ page }) => {
  await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div style="height: 200vh"></div><div id="row" style="height: 100px"><input id="container-element"></div>`
    )
  })
  await page.locator("#row input").focus()

  const { scrollBefore, scrollAfter } = await page.evaluate(async () => {
    const scrollBefore = window.scrollY

    window.Turbo.renderStreamMessage(`
      <turbo-stream action="replace" target="row">
        <template><div id="row" style="height: 100px">Done</div></template>
      </turbo-stream>
    `)

    await new Promise((resolve) => requestAnimationFrame(resolve))
    await new Promise((resolve) => requestAnimationFrame(resolve))

    return { scrollBefore, scrollAfter: window.scrollY }
  })

  await expect(page.locator("#row")).toHaveText("Done")
  await expect(page.locator("#container-element")).not.toBeFocused()
  expect(scrollBefore).toBeGreaterThan(0)
  expect(scrollAfter).toEqual(scrollBefore)
})

test("replacing the focused element restores focus when a later element has the same id", async ({ page }) => {
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", `<input id="container-element">`))
  await page.locator("#container input").focus()

  await page.evaluate(() => {
    window.Turbo.renderStreamMessage(`
      <turbo-stream action="update" target="container">
        <template><textarea id="container-element"></textarea></template>
      </turbo-stream>
    `)
  })

  await expect(page.locator("textarea#container-element")).toBeFocused()
})

test("dispatches a turbo:before-morph-element & turbo:morph-element for each morph stream action", async ({ page }) => {
  await page.evaluate(() => {
    window.Turbo.renderStreamMessage(`
      <turbo-stream action="replace" method="morph" target="message_1">
        <template>
          <div id="message_1">
            <h1>Morphed</h1>
          </div>
        </template>
      </turbo-stream>
    `)
  })

  await nextEventOnTarget(page, "message_1", "turbo:before-morph-element")
  await nextEventOnTarget(page, "message_1", "turbo:morph-element")
  await expect(page.locator("#message_1")).toHaveText("Morphed")
})

test("preventing a turbo:before-morph-element prevents the morph", async ({ page }) => {
  await page.evaluate(() => {
    addEventListener("turbo:before-morph-element", (event) => {
      event.preventDefault()
    })
  })

  await page.evaluate(() => {
    window.Turbo.renderStreamMessage(`
      <turbo-stream action="replace" method="morph" target="message_1">
        <template>
          <div id="message_1">
            <h1>Morphed</h1>
          </div>
        </template>
      </turbo-stream>
    `)
  })

  await nextEventOnTarget(page, "message_1", "turbo:before-morph-element")
  await noNextEventOnTarget(page, "message_1", "turbo:morph-element")
  await expect(page.locator("#message_1")).toHaveText("Morph me")
})

test("rendering a stream message into the HTML executes it", async ({ page }) => {
  await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      "afterbegin",
      `
        <turbo-stream action="append" target="messages">
          <template>
            <div class="message">Hello world!</div>
          </template>
        </turbo-stream>
      `
    )
  })

  const messages = page.locator("#messages .message")
  await expect(messages).toHaveText(["First", "Hello world!"])
})
