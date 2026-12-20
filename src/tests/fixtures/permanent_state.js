window.permanentStateLog = []
window.eventSourceLog = []

class LoggingElement extends HTMLElement {
  connectedCallback() {
    window.permanentStateLog.push(`${this.id}: connected`)
  }

  disconnectedCallback() {
    window.permanentStateLog.push(`${this.id}: disconnected`)
  }
}

customElements.define("logging-element", LoggingElement)

customElements.define(
  "movable-logging-element",
  class extends LoggingElement {
    connectedMoveCallback() {
      window.permanentStateLog.push(`${this.id}: moved`)
    }
  }
)

window.EventSource = class extends window.EventSource {
  constructor(...args) {
    super(...args)
    window.eventSourceLog.push("open")
  }

  close() {
    window.eventSourceLog.push("close")
    super.close()
  }
}
