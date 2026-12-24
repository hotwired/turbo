import { StreamElement } from "../../elements"
import { nextAnimationFrame, nextEventLoopTick } from "../../util"
import { DOMTestCase } from "../helpers/dom_test_case"
import { assert, waitUntil } from "@open-wc/testing"
import { sleep } from "../helpers/page"
import * as Turbo from "../../index"

function createStreamElement(action, target, templateElement, attributes = {}) {
  const element = new StreamElement()
  if (action) element.setAttribute("action", action)
  if (target) element.setAttribute("target", target)
  if (templateElement) element.appendChild(templateElement)
  Object.entries(attributes).forEach((attribute) => element.setAttribute(...attribute))
  return element
}

function createTemplateElement(html) {
  const element = document.createElement("template")
  element.innerHTML = html
  return element
}

function createAppendStream(text) {
  return createStreamElement("append", "hello", createTemplateElement(text))
}

const originalRequestAnimationFrame = window.requestAnimationFrame.bind(window)

// Like a browser, runs the callback once the page is visible.
function requestAnimationFrameWhenVisible(callback) {
  originalRequestAnimationFrame(() => {
    if (document.visibilityState === "hidden") {
      requestAnimationFrameWhenVisible(callback)
    } else {
      callback()
    }
  })
}

function hidePage() {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" })
}

function showPage() {
  delete document.visibilityState
}

export class StreamElementTests extends DOMTestCase {}

let subject

setup(() => {
  window.requestAnimationFrame = requestAnimationFrameWhenVisible
  subject = new StreamElementTests()
  subject.setup()
  subject.fixtureHTML = `<div><div id="hello">Hello Turbo</div></div>`
})

teardown(async () => {
  showPage()
  window.requestAnimationFrame = originalRequestAnimationFrame
  // Let streams still waiting for a frame render now, rather than during the next test.
  await nextAnimationFrame()
})

test("action=append", async () => {
  const element = createStreamElement("append", "hello", createTemplateElement("<span> Streams</span>"))
  const element2 = createStreamElement("append", "hello", createTemplateElement("<span> and more</span>"))

  assert.equal(subject.find("#hello")?.textContent, "Hello Turbo")

  subject.append(element)
  await nextAnimationFrame()

  assert.equal(subject.find("#hello")?.textContent, "Hello Turbo Streams")
  assert.isNull(element.parentElement)

  subject.append(element2)
  await nextAnimationFrame()

  assert.equal(subject.find("#hello")?.textContent, "Hello Turbo Streams and more")
  assert.isNull(element2.parentElement)
})

test("action=append with a form template containing an input named id", async () => {
  const element = createStreamElement(
    "append",
    "hello",
    createTemplateElement(' <form id="child_1"><input type="hidden" name="id" value="First"></form> tail1 ')
  )
  const element2 = createStreamElement(
    "append",
    "hello",
    createTemplateElement(
      '<form id="child_1"><input type="hidden" name="id" value="New First"></form> <form id="child_2"><input type="hidden" name="id" value="Second"></form> tail2 '
    )
  )
  assert.equal(subject.find("#hello")?.textContent, "Hello Turbo")

  subject.append(element)
  await nextAnimationFrame()

  assert.equal(subject.find("#hello")?.innerHTML, 'Hello Turbo <form id="child_1"><input type="hidden" name="id" value="First"></form> tail1 ')
  assert.isNull(element.parentElement)

  subject.append(element2)
  await nextAnimationFrame()

  assert.equal(subject.find("#hello")?.innerHTML, 'Hello Turbo  tail1 <form id="child_1"><input type="hidden" name="id" value="New First"></form> <form id="child_2"><input type="hidden" name="id" value="Second"></form> tail2 ')
})

test("action=append with children ID already present in target", async () => {
  const element = createStreamElement("append", "hello", createTemplateElement(' <div id="child_1">First</div> tail1 '))
  const element2 = createStreamElement(
    "append",
    "hello",
    createTemplateElement('<div id="child_1">New First</div> <div id="child_2">Second</div> tail2 ')
  )
  assert.equal(subject.find("#hello")?.textContent, "Hello Turbo")

  subject.append(element)
  await nextAnimationFrame()

  assert.equal(subject.find("#hello")?.textContent, "Hello Turbo First tail1 ")
  assert.isNull(element.parentElement)

  subject.append(element2)
  await nextAnimationFrame()

  assert.equal(subject.find("#hello")?.textContent, "Hello Turbo  tail1 New First Second tail2 ")
})

test("action=prepend", async () => {
  const element = createStreamElement("prepend", "hello", createTemplateElement("<span>Streams </span>"))
  const element2 = createStreamElement("prepend", "hello", createTemplateElement("<span>and more </span>"))
  assert.equal(subject.find("#hello")?.textContent, "Hello Turbo")

  subject.append(element)
  await nextAnimationFrame()

  assert.equal(subject.find("#hello")?.textContent, "Streams Hello Turbo")
  assert.isNull(element.parentElement)

  subject.append(element2)
  await nextAnimationFrame()

  assert.equal(subject.find("#hello")?.textContent, "and more Streams Hello Turbo")
  assert.isNull(element.parentElement)
})

test("action=prepend with a form template containing an input named id", async () => {
  const element = createStreamElement("prepend", "hello", createTemplateElement('<form id="child_1"><input type="hidden" name="id" value="First"></form> tail1 '))
  const element2 = createStreamElement(
    "prepend",
    "hello",
    createTemplateElement(
      '<form id="child_1"><input type="hidden" name="id" value="New First"></form> <form id="child_2"><input type="hidden" name="id" value="Second"></form> tail2 '
    )
  )
  assert.equal(subject.find("#hello")?.textContent, "Hello Turbo")

  subject.append(element)
  await nextAnimationFrame()

  assert.equal(subject.find("#hello")?.innerHTML, '<form id="child_1"><input type="hidden" name="id" value="First"></form> tail1 Hello Turbo')
  assert.isNull(element.parentElement)

  subject.append(element2)
  await nextAnimationFrame()

  assert.equal(subject.find("#hello")?.innerHTML, '<form id="child_1"><input type="hidden" name="id" value="New First"></form> <form id="child_2"><input type="hidden" name="id" value="Second"></form> tail2  tail1 Hello Turbo')
})

test("action=prepend with children ID already present in target", async () => {
  const element = createStreamElement("prepend", "hello", createTemplateElement('<div id="child_1">First</div> tail1 '))
  const element2 = createStreamElement(
    "prepend",
    "hello",
    createTemplateElement('<div id="child_1">New First</div> <div id="child_2">Second</div> tail2 ')
  )
  assert.equal(subject.find("#hello")?.textContent, "Hello Turbo")

  subject.append(element)
  await nextAnimationFrame()

  assert.equal(subject.find("#hello")?.textContent, "First tail1 Hello Turbo")
  assert.isNull(element.parentElement)

  subject.append(element2)
  await nextAnimationFrame()

  assert.equal(subject.find("#hello")?.textContent, "New First Second tail2  tail1 Hello Turbo")
})

test("action=remove", async () => {
  const element = createStreamElement("remove", "hello")
  assert.ok(subject.find("#hello"))

  subject.append(element)
  await nextAnimationFrame()

  assert.notOk(subject.find("#hello"))
  assert.isNull(element.parentElement)
})

test("action=replace", async () => {
  const element = createStreamElement("replace", "hello", createTemplateElement(`<h1 id="hello">Hello Turbo</h1>`))
  assert.equal(subject.find("#hello")?.textContent, "Hello Turbo")
  assert.ok(subject.find("div#hello"))

  subject.append(element)
  await nextAnimationFrame()

  assert.equal(subject.find("#hello")?.textContent, "Hello Turbo")
  assert.notOk(subject.find("div#hello"))
  assert.ok(subject.find("h1#hello"))
  assert.isNull(element.parentElement)
})

test("action=update", async () => {
  const element = createStreamElement("update", "hello", createTemplateElement("Goodbye Turbo"))
  assert.equal(subject.find("#hello")?.textContent, "Hello Turbo")

  subject.append(element)
  await nextAnimationFrame()

  assert.equal(subject.find("#hello")?.textContent, "Goodbye Turbo")
  assert.isNull(element.parentElement)
})

test("action=after", async () => {
  const element = createStreamElement("after", "hello", createTemplateElement(`<h1 id="after">After Turbo</h1>`))
  assert.equal(subject.find("#hello")?.textContent, "Hello Turbo")

  subject.append(element)
  await nextAnimationFrame()

  assert.equal(subject.find("#hello")?.nextSibling?.textContent, "After Turbo")
  assert.ok(subject.find("div#hello"))
  assert.ok(subject.find("h1#after"))
  assert.isNull(element.parentElement)
})


test("action=after with children ID already present in target", async () => {
  subject.fixtureHTML = `<div id="hello"><div id="top">Top</div><div id="middle">Middle</div><div id="bottom">Bottom</div></div>`
  const element = createStreamElement("after", "top", createTemplateElement(' <div id="middle">New Middle</div> tail1 '))

  subject.append(element)
  await nextAnimationFrame()

  assert.equal(subject.find("#hello")?.textContent, "Top New Middle tail1 Bottom")
})

test("action=before", async () => {
  const element = createStreamElement("before", "hello", createTemplateElement(`<h1 id="before">Before Turbo</h1>`))
  assert.equal(subject.find("#hello")?.textContent, "Hello Turbo")

  subject.append(element)
  await nextAnimationFrame()

  assert.equal(subject.find("#hello")?.previousSibling?.textContent, "Before Turbo")
  assert.ok(subject.find("div#hello"))
  assert.ok(subject.find("h1#before"))
  assert.isNull(element.parentElement)
})


test("action=before with children ID already present in target", async () => {
  subject.fixtureHTML = `<div id="hello"><div id="top">Top</div><div id="middle">Middle</div><div id="bottom">Bottom</div></div>`
  const element = createStreamElement("before", "bottom", createTemplateElement(' <div id="middle">New Middle</div> tail1 '))

  subject.append(element)
  await nextAnimationFrame()

  assert.equal(subject.find("#hello")?.textContent, "Top New Middle tail1 Bottom")
})

test("test action=refresh", async () => {
  document.body.setAttribute("data-modified", "")
  assert.ok(document.body.hasAttribute("data-modified"))

  const element = createStreamElement("refresh")
  let refreshCompleted = false
  const onLoad = () => {
    refreshCompleted = true
  }
  document.addEventListener("turbo:load", onLoad, { once: true })

  try {
    subject.append(element)
    await waitUntil(() => refreshCompleted, "refresh did not finish", { timeout: 1500 })
  } finally {
    document.removeEventListener("turbo:load", onLoad)
  }

  assert.notOk(document.body.hasAttribute("data-modified"))
})

test("test action=refresh discarded when matching request id", async () => {
  Turbo.session.recentRequests.add("123")

  document.body.setAttribute("data-modified", "")
  assert.ok(document.body.hasAttribute("data-modified"))

  const element = createStreamElement("refresh")
  element.setAttribute("request-id", "123")
  subject.append(element)

  await sleep(250)

  assert.ok(document.body.hasAttribute("data-modified"))
})

test("action=replace method=morph", async () => {
  const templateElement = createTemplateElement(`<h1 id="hello">Hello Turbo Morphed</h1>`)
  const element = createStreamElement("replace", "hello", templateElement, { method: "morph" })

  assert.equal(subject.find("div#hello")?.textContent, "Hello Turbo")

  subject.append(element)
  await nextAnimationFrame()

  assert.notOk(subject.find("div#hello"))
  assert.equal(subject.find("h1#hello")?.textContent, "Hello Turbo Morphed")
})

test("action=replace method=morph with text content change", async () => {
  const templateElement = createTemplateElement(`<div id="hello">Hello Turbo Morphed</div>`)
  const element = createStreamElement("replace", "hello", templateElement, { method: "morph" })

  assert.equal(subject.find("div#hello")?.textContent, "Hello Turbo")

  subject.append(element)
  await nextAnimationFrame()

  assert.ok(subject.find("div#hello"))
  assert.equal(subject.find("div#hello")?.textContent, "Hello Turbo Morphed")
})

test("action=update method=morph", async () => {
  const templateElement = createTemplateElement(`<h1 id="hello-child-element">Hello Turbo Morphed</h1>`)
  const element = createStreamElement("update", "hello", templateElement, { method: "morph" })
  const target = subject.find("div#hello")
  assert.equal(target?.textContent, "Hello Turbo")
  element.setAttribute("children-only", true)

  subject.append(element)

  await nextAnimationFrame()

  assert.ok(subject.find("div#hello"))
  assert.ok(subject.find("div#hello > h1#hello-child-element"))
  assert.equal(subject.find("div#hello > h1#hello-child-element").textContent, "Hello Turbo Morphed")
})

test("streams render in order when the page hides while one is waiting", async () => {
  subject.append(createAppendStream(" 1"))
  hidePage()
  subject.append(createAppendStream(" 2"))
  subject.append(createAppendStream(" 3"))
  await nextEventLoopTick()

  assert.equal(subject.find("#hello").textContent, "Hello Turbo 1 2 3")

  showPage()
  await nextAnimationFrame()

  assert.equal(subject.find("#hello").textContent, "Hello Turbo 1 2 3")
})

test("streams render in order when the page is shown while one is waiting", async () => {
  hidePage()
  subject.append(createAppendStream(" 1"))
  showPage()
  // Run the frame before the first stream's timer, which browsers can delay.
  window.requestAnimationFrame = (callback) => callback()
  subject.append(createAppendStream(" 2"))
  await nextEventLoopTick()

  assert.equal(subject.find("#hello").textContent, "Hello Turbo 1 2")
})

test("a stream keeps waiting for its own frame when an older one renders", async () => {
  subject.append(createAppendStream(" 1"))
  hidePage()
  subject.append(createAppendStream(" 2"))
  showPage()
  let renderNextFrame
  window.requestAnimationFrame = (callback) => { renderNextFrame = callback }
  subject.append(createAppendStream(" 3"))
  await nextEventLoopTick()

  assert.equal(subject.find("#hello").textContent, "Hello Turbo 1 2")

  renderNextFrame()
  await nextEventLoopTick()

  assert.equal(subject.find("#hello").textContent, "Hello Turbo 1 2 3")
})

test("a canceled stream stays unrendered when a newer stream arrives while the page is hidden", async () => {
  const canceled = createAppendStream(" canceled")
  canceled.addEventListener("turbo:before-stream-render", (event) => event.preventDefault())

  subject.append(canceled)
  hidePage()
  subject.append(createAppendStream(" next"))
  await nextEventLoopTick()
  showPage()
  await nextAnimationFrame()

  assert.equal(subject.find("#hello").textContent, "Hello Turbo next")
})

test("a newer stream renders while the page is hidden when an older one fails to render", async () => {
  const error = new Error("failed to render")
  const failing = createAppendStream(" failing")
  failing.addEventListener("turbo:before-stream-render", ({ detail }) => {
    detail.render = () => { throw error }
  })
  const reportedErrors = []
  const consoleError = console.error
  console.error = (error) => reportedErrors.push(error)

  try {
    subject.append(failing)
    hidePage()
    subject.append(createAppendStream(" next"))
    await nextEventLoopTick()
    showPage()
    await nextAnimationFrame()
  } finally {
    console.error = consoleError
  }

  assert.equal(subject.find("#hello").textContent, "Hello Turbo next")
  assert.deepEqual(reportedErrors, [error])
})

test("a newer stream renders while the page is hidden when an older one is still rendering", async () => {
  const pending = createAppendStream(" pending")
  pending.addEventListener("turbo:before-stream-render", ({ detail }) => {
    detail.render = () => new Promise(() => {})
  })

  subject.append(pending)
  hidePage()
  subject.append(createAppendStream(" next"))
  await nextEventLoopTick()

  assert.equal(subject.find("#hello").textContent, "Hello Turbo next")
})
