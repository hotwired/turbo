import { assert } from "@open-wc/testing"
import { FetchResponse } from "../../http/fetch_response"

test("a quoted charset parameter determines the response encoding", async () => {
  const bytes = new Uint8Array([0x63, 0x61, 0x66, 0xe9])
  const response = buildResponse(bytes, 'text/html; title="note; charset=utf-8"; Charset="iso_8859-1:1987"')

  assert.equal(await response.responseHTML, "café")
})

for (const contentType of [
  "text/html; x-charset=windows-1252",
  'text/html; title="note; charset=windows-1252"',
  'text/html; title="note; charset=windows-1252',
  'text/html; title="note; charset=windows-1252\\',
  'text/html; charset="windows-1252\\',
  "text/html; charset=windows-1252:unknown"
]) {
  test(`an absent or unsupported charset falls back to UTF-8 for ${contentType}`, async () => {
    const response = buildResponse("café", contentType)

    assert.equal(await response.responseHTML, "café")
  })
}

test("a UTF-8 byte order mark takes precedence over a declared legacy charset", async () => {
  const bytes = new TextEncoder().encode("\uFEFFcafé")
  const response = buildResponse(bytes, "text/html; charset=windows-1252")

  assert.equal(await response.responseHTML, "café")
})

test("non-HTML response text retains Fetch's UTF-8 decoding", async () => {
  const response = buildResponse('{"word":"café"}', "application/json; charset=windows-1252")

  assert.equal(await response.responseText, '{"word":"café"}')
})

test("overriding responseText does not alter responseHTML", async () => {
  class CustomFetchResponse extends FetchResponse {
    get responseText() {
      return Promise.resolve("Custom response text")
    }
  }

  const response = new CustomFetchResponse(new Response("Response HTML", {
    headers: { "Content-Type": "text/html" }
  }))

  assert.equal(await response.responseHTML, "Response HTML")
})

function buildResponse(body, contentType) {
  return new FetchResponse(new Response(body, { headers: { "Content-Type": contentType } }))
}
