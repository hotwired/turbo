import { assert } from "@open-wc/testing"
import { isPrefixedBy } from "../../core/url"

test("isPrefixedBy matches the root path with query strings and fragments", () => {
  const root = new URL("https://example.com/en-GB/app")

  assert.isTrue(isPrefixedBy(new URL("https://example.com/en-GB/app"), root))
  assert.isTrue(isPrefixedBy(new URL("https://example.com/en-GB/app/"), root))
  assert.isTrue(isPrefixedBy(new URL("https://example.com/en-GB/app?hello=World"), root))
  assert.isTrue(isPrefixedBy(new URL("https://example.com/en-GB/app#section"), root))
  assert.isTrue(isPrefixedBy(new URL("https://example.com/en-GB/app?"), root))
  assert.isTrue(isPrefixedBy(new URL("https://example.com/en-GB/app#"), root))
  assert.isTrue(isPrefixedBy(new URL("https://example.com/en-GB/app/nested?a=1#b"), root))

  assert.isFalse(isPrefixedBy(new URL("https://example.com/en-GB/applet"), root))
  assert.isFalse(isPrefixedBy(new URL("https://example.com/en-GB/applet?next=/en-GB/app/"), root))
  assert.isFalse(isPrefixedBy(new URL("https://example.com/nl-NL/app"), root))
  assert.isFalse(isPrefixedBy(new URL("https://other.example/en-GB/app"), root))
  assert.isFalse(isPrefixedBy(new URL("https://user:pass@example.com/en-GB/app"), root))
})
