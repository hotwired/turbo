import express, { Router } from "express"
import bodyParser from "body-parser"
import multer from "multer"
import path from "path"
import url, { fileURLToPath } from "url"
import fs from "fs"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const { json, urlencoded } = bodyParser

const router = Router()
const streamResponses = new Set()

router.use(multer().none())

router.use((request, response, next) => {
  if (request.accepts(["text/html", "application/xhtml+xml", "text/event-stream"])) {
    next()
  } else {
    response.sendStatus(422)
  }
})

router.post("/redirect", (request, response) => {
  const { path, sleep, ...query } = request.body
  const { pathname, query: searchParams } = url.parse(
    path ?? request.query.path ?? "/src/tests/fixtures/one.html",
    true
  )
  const enctype = request.get("Content-Type")
  if (enctype) {
    query.enctype = enctype
  }
  setTimeout(
    () => response.redirect(303, url.format({ pathname, query: { ...query, ...searchParams } })),
    parseInt(sleep || "0", 10)
  )
})

router.get("/redirect", (request, response) => {
  const { path, ...query } = request.query
  const pathname = path ?? "/src/tests/fixtures/one.html"
  const enctype = request.get("Content-Type")
  if (enctype) {
    query.enctype = enctype
  }
  response.redirect(301, url.format({ pathname, query }))
})

router.post("/refresh", (request, response) => {
  const { sleep } = request.body
  setTimeout(() => response.redirect("back"), parseInt(sleep || "0", 10))
})

router.route("/native_form_history").get(renderNativeFormHistory).post(renderNativeFormHistory)

router.post("/reject/tall", (request, response) => {
  const { status } = request.body
  const fixture = path.join(__dirname, `../../src/tests/fixtures/422_tall.html`)

  response.status(parseInt(status || "422", 10)).sendFile(fixture)
})

router.post("/reject/exceptional", (_request, response) => {
  const fixture = path.join(__dirname, "fixtures/422_exceptional.html")

  response.status(422).sendFile(fixture)
})

router.post("/reject/tracked-assets", (_request, response) => {
  const fixture = path.join(__dirname, "fixtures/422_tracked_assets.html")

  response.status(422).sendFile(fixture)
})

router.get("/get-form-reload-error", (request, response) => {
  const fixture = path.join(__dirname, "fixtures/get_form_reload_error.html")
  let html = fs.readFileSync(fixture, "utf8")

  if (request.query.compatible === "true") {
    html = html.replace(
      /<script id="form-reload-version"[\s\S]*?<\/script>/,
      '<script id="form-reload-version" data-turbo-track="reload">window.formReloadVersion = "source"</script>'
    )
  }
  if (request.query.reload === "true") {
    html = html.replace("</head>", '<meta name="turbo-visit-control" content="reload"></head>')
  }

  response.type("html").status(422).send(html)
})

router.post("/reject/morph", (request, response) => {
  const { status } = request.body
  const fixture = path.join(__dirname, `../../src/tests/fixtures/422_morph.html`)

  response.status(parseInt(status || "422", 10)).sendFile(fixture)
})

router.post("/reject/view-transition", (request, response) => {
  const { status } = request.body
  const fixture = path.join(__dirname, `../../src/tests/fixtures/form_view_transition_${status}.html`)

  response.status(parseInt(status || "422", 10)).sendFile(fixture)
})

router.post("/reject", (request, response) => {
  const { status } = request.body
  const fixture = path.join(__dirname, `../../src/tests/fixtures/${status}.html`)

  response.status(parseInt(status || "422", 10)).sendFile(fixture)
})

router.get("/error_scroll/:status/:scroll", (request, response) => {
  const isVisit = request.get("X-Turbo-Request-Id") !== undefined
  const fixture = path.join(__dirname, `fixtures/error_scroll_${isVisit ? "destination" : "source"}.html`)
  const html = fs.readFileSync(fixture, "utf8").replace("$SCROLL_MODE", request.params.scroll)

  response.type("html").status(isVisit ? parseInt(request.params.status, 10) : 200).send(html)
})

router.get("/headers", (request, response) => {
  const template = fs.readFileSync("src/tests/fixtures/headers.html").toString()
  response
    .type("html")
    .status(200)
    .send(template.replace("$HEADERS", JSON.stringify(request.headers, null, 4)))
})

for (const name of ["source", "destination"]) {
  router.get(`/csp_nonce/${name}`, (_request, response) => {
    const fixture = path.join(__dirname, `fixtures/csp_nonce_${name}.html`)
    response.set(
      "Content-Security-Policy",
      "script-src 'nonce-turbo-test-nonce' 'nonce-explicit-test-nonce'; style-src 'unsafe-inline'"
    )
    response.sendFile(fixture)
  })
}

for (const name of ["source", "destination", "frame"]) {
  router.get(`/csp_injection/${name}`, (_request, response) => {
    response.set("Content-Security-Policy", "script-src 'nonce-page-nonce'; style-src 'unsafe-inline'")
    response.sendFile(path.join(__dirname, `fixtures/csp_injection_${name}.html`))
  })
}

router.post("/csp_injection/stream", (_request, response) => {
  response.type("text/vnd.turbo-stream.html").send(`
    <turbo-stream action="append" target="log">
      <template>
        <p id="streamed">Streamed</p>
        <script nonce="page-nonce">window.streamTrustedRan = true</script>
        <script>window.streamInjectedRan = true</script>
      </template>
    </turbo-stream>
  `)
})

router.get("/content_security_policy/:policy", (request, response) => {
  const base = "default-src 'none'; script-src 'self'; connect-src 'self'"
  const policies = {
    none: "default-src 'none'",
    scripts: base,
    self: `${base}; style-src 'self'`,
    inline: `${base}; style-src 'unsafe-inline'`,
    nonce: `${base}; style-src 'nonce-123'`
  }
  if (request.params.policy === "hash") {
    const hash = request.query.hash
    if (typeof hash !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(hash)) return response.sendStatus(400)
    policies.hash = `${base}; style-src 'sha256-${hash}'`
  }
  const policy = policies[request.params.policy]
  if (typeof policy !== "string") return response.sendStatus(404)

  response.set("Content-Security-Policy", policy)
  response.sendFile(path.join(__dirname, "fixtures/content_security_policy.html"))
})

router.get("/delayed_response", (request, response) => {
  const { status } = request.query
  const fixture = path.join(__dirname, "../../src/tests/fixtures/one.html")
  setTimeout(() => response.status(parseInt(status || "200")).sendFile(fixture), 1000)
})

router.get("/interrupted_response", (request, response) => {
  const { status } = request.query
  response.type("html").status(parseInt(status || "200")).write("<!DOCTYPE html><html><head><title>Interrupted</title></head><body>")
  setTimeout(() => response.destroy(), 100)
})

router.get("/delayed_response_body", (request, response) => {
  const { status, disconnect } = request.query
  const fixture = fs.readFileSync(path.join(__dirname, "fixtures/frames/frame.html"), "utf8")
  const [head, body] = fixture.split("<body>")

  response.type("html").status(parseInt(status || "200", 10))
  response.write(`${head}<body>`)

  const timeout = setTimeout(() => {
    if (disconnect) {
      response.destroy()
    } else {
      response.end(body)
    }
  }, 1000)
  response.on("close", () => clearTimeout(timeout))
})

router.get("/windows1252_response", (request, response) => {
  const body = Buffer.from(
    '<!DOCTYPE html><html><head><title>Windows-1252</title></head><body><turbo-frame id="frame">caf\xe9</turbo-frame></body></html>',
    "latin1"
  )

  response.set("Content-Type", "text/html; charset=windows-1252")
  response.status(200).send(body)
})

router.post("/messages", (request, response) => {
  const params = { ...request.body, ...request.query }
  const { content, id, status, type, target, targets } = params
  if (typeof content == "string") {
    receiveMessage(content, id, target)
    if (type == "stream" && acceptsStreams(request)) {
      response.type("text/vnd.turbo-stream.html; charset=utf-8")
      response.send(targets ? renderMessageForTargets(content, id, targets) : renderMessage(content, id, target))
    } else {
      response.sendStatus(parseInt(status || "201", 10))
    }
  } else {
    response.sendStatus(422)
  }
})

router.post("/refreshes", (request, response) => {
  const params = { ...request.body, ...request.query }
  const { requestId } = params

  if(acceptsStreams(request)){
    response.type("text/vnd.turbo-stream.html; charset=utf-8")
    response.send(renderPageRefresh(requestId))
  } else {
    response.sendStatus(201)
  }
})

router.get("/request_id_header", (request, response) => {
  const turboRequestHeader = request.get("X-Turbo-Request-Id")

  if (turboRequestHeader) {
    response.send(turboRequestHeader);
  } else {
    response.status(404).send("X-Turbo-Request header not found")
  }
})

router.post("/notfound", (request, response) => {
  response.type("html").status(404).send("<html><body><h1>Not found</h1></body></html>")
})

router.get("/stream-response", (request, response) => {
  const params = { ...request.body, ...request.query }
  const { content, target, targets } = params
  if (acceptsStreams(request)) {
    response.type("text/vnd.turbo-stream.html; charset=utf-8")
    response.send(targets ? renderMessageForTargets(content, null, targets) : renderMessage(content, target))
  } else {
    response.sendStatus(422)
  }
})

router.put("/messages/:id", (request, response) => {
  const { content, type } = request.body
  const { id } = request.params
  if (typeof content == "string") {
    receiveMessage(content, id)
    if (type == "stream" && acceptsStreams(request)) {
      response.type("text/vnd.turbo-stream.html; charset=utf-8")
      response.send(renderMessage(id + ": " + content, id))
    } else {
      response.sendStatus(200)
    }
  } else {
    response.sendStatus(422)
  }
})

router.get("/messages", (request, response) => {
  response.set({
    "Cache-Control": "no-cache",
    "Content-Type": "text/event-stream",
    Connection: "keep-alive",
  })

  response.on("close", () => {
    streamResponses.delete(response)
    response.end()
  })

  response.flushHeaders()
  response.write("data:\n\n")
  streamResponses.add(response)
})

router.get("/frame-navigation/empty-head-fragment", (_request, response) => {
  response.type("html").send('<turbo-frame id="empty-head"><h2>Frame updated</h2></turbo-frame>')
})

router.get(["/file.unknown_svg", "/file.SVG"], (request, response) => {
  response.set({
    "Content-Type": "image/svg+xml"
  })
  response.sendFile(path.join(__dirname, "../../src/tests/fixtures/svg.svg"))
})

router.get("/file.unknown_html", (request, response) => {
  response.set({
    "Content-Type": "text/html"
  })
  response.sendFile(path.join(__dirname, "../../src/tests/fixtures/visit.html"))
})

router.get("/download", (request, response) => {
  response.download(path.join(__dirname, "../../src/tests/fixtures/svg.svg"))
})

function receiveMessage(content, id, target) {
  const data = renderSSEData(renderMessage(content, id, target))
  for (const response of streamResponses) {
    console.log("delivering message to stream", response.socket?.remotePort)
    response.write(data)
  }
}

function renderNativeFormHistory(request, response) {
  const fixture = path.join(__dirname, "fixtures/native_form_history.html")
  const turboScript = request.query.turbo === "false" ? "" : '<script src="/dist/turbo.es2017-umd.js" data-turbo-track="reload"></script>'
  const message = typeof request.body.message === "string" ? request.body.message : ""
  const html = fs.readFileSync(fixture, "utf8")
    .replace("$TURBO_SCRIPT", turboScript)
    .replace("$REQUEST_METHOD", request.method)
    .replace("$SUBMITTED_MESSAGE", escapeHTML(message))

  response.type("html").send(html)
}

function renderMessage(content, id, target = "messages") {
  return `
    <turbo-stream id="${id}" action="append" target="${target}"><template>
      <div class="message">${escapeHTML(content)}</div>
    </template></turbo-stream>
  `
}

function renderMessageForTargets(content, id, targets) {
  return `
    <turbo-stream id="${id}" action="append" targets="${targets}"><template>
      <div class="message">${escapeHTML(content)}</div>
    </template></turbo-stream>
  `
}

function renderPageRefresh(requestId) {
  return `
    <turbo-stream action="refresh" request-id="${requestId}"></turbo-stream>
  `
}

function acceptsStreams(request) {
  return !!request.accepts("text/vnd.turbo-stream.html")
}

function renderSSEData(data) {
  return (
    `${data}`
      .split("\n")
      .map((line) => "data:" + line)
      .join("\n") + "\n\n"
  )
}

function escapeHTML(html) {
  return html.replace(/&/g, "&amp;").replace(/</g, "&lt;")
}
const app = express()

app.use(json({ limit: "1mb" }), urlencoded({ extended: true }))
app.use(express.static("."))
app.use(/\/__turbo/, router)

const port = parseInt(process.env.PORT || "9000")

app.listen(port, () => {
  console.log(`Test server listening on port ${port}`)
})

export const TestServer = router
