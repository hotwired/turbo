const preparedResponseHTML = new WeakMap()

export function storeResponseHTML(fetchResponse, responseHTML) {
  preparedResponseHTML.set(fetchResponse, responseHTML)
}

export function takeResponseHTML(fetchResponse) {
  const responseHTML = preparedResponseHTML.get(fetchResponse)
  preparedResponseHTML.delete(fetchResponse)
  return responseHTML
}
