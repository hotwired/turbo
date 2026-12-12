const pendingStreamResponses = new WeakMap()

export function registerStreamResponse(response) {
  const pendingResponse = { body: readResponseHTML(response) }
  pendingStreamResponses.set(response, pendingResponse)
  queueMicrotask(() => pendingStreamResponses.delete(response))
  return pendingResponse
}

export function claimStreamResponse(response, finishForm) {
  const pendingResponse = pendingStreamResponses.get(response)
  if (pendingResponse) pendingResponse.formCompletion = finishForm(pendingResponse.body)
}

async function readResponseHTML(response) {
  return response.responseHTML
}
