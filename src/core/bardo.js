export class Bardo {
  #holder = null
  #markers = new Map()

  static async preservingPermanentElements(delegate, permanentElementMap, callback) {
    const bardo = new this(delegate, permanentElementMap)
    bardo.enter()
    try {
      await callback()
      bardo.leave()
    } finally {
      bardo.release()
    }
  }

  constructor(delegate, permanentElementMap) {
    this.delegate = delegate
    this.permanentElementMap = withoutNestedPairs(permanentElementMap)
  }

  enter() {
    for (const id in this.permanentElementMap) {
      const [currentPermanentElement, newPermanentElement] = this.permanentElementMap[id]
      this.delegate.enteringBardo(currentPermanentElement, newPermanentElement)
      this.replaceNewPermanentElementWithPlaceholder(newPermanentElement)
      this.holdCurrentPermanentElement(currentPermanentElement)
    }
  }

  leave() {
    for (const id in this.permanentElementMap) {
      const [currentPermanentElement] = this.permanentElementMap[id]
      this.replaceCurrentPermanentElementWithClone(currentPermanentElement)
      this.replacePlaceholderWithPermanentElement(currentPermanentElement)
      this.delegate.leavingBardo(currentPermanentElement)
    }
  }

  release() {
    for (const [permanentElement, marker] of this.#markers) {
      replaceByMoving(marker, permanentElement)
    }
    this.#holder?.host.remove()
  }

  replaceNewPermanentElementWithPlaceholder(permanentElement) {
    const placeholder = createPlaceholderForPermanentElement(permanentElement)
    permanentElement.replaceWith(placeholder)
  }

  holdCurrentPermanentElement(permanentElement) {
    if (this.delegate.canHoldPermanentElements && canHold(permanentElement) && !this.#isWithinPermanentElement(permanentElement)) {
      this.#holder ??= createHolder()
      const marker = document.createComment("turbo-permanent")
      permanentElement.before(marker)
      this.#holder.moveBefore(permanentElement, null)
      this.#markers.set(permanentElement, marker)
    }
  }

  replaceCurrentPermanentElementWithClone(permanentElement) {
    const clone = permanentElement.cloneNode(true)
    const marker = this.#markers.get(permanentElement) ?? permanentElement
    marker.replaceWith(clone)
  }

  replacePlaceholderWithPermanentElement(permanentElement) {
    const placeholder = this.getPlaceholderById(permanentElement.id)
    if (placeholder) replaceByMoving(placeholder, permanentElement)
  }

  getPlaceholderById(id) {
    return this.placeholders.find((element) => element.content == id)
  }

  get placeholders() {
    return [...document.querySelectorAll("meta[name=turbo-permanent-placeholder][content]")]
  }

  #isWithinPermanentElement(element) {
    return Object.values(this.permanentElementMap).some(([current]) => current !== element && current.contains(element))
  }
}

function withoutNestedPairs(permanentElementMap) {
  const entries = Object.entries(permanentElementMap)

  return Object.fromEntries(
    entries.filter(([, pair]) => !entries.some(([, otherPair]) => isNestedWithin(pair, otherPair)))
  )
}

function isNestedWithin([currentElement, newElement], [currentAncestor, newAncestor]) {
  return currentAncestor !== currentElement &&
    currentAncestor.contains(currentElement) &&
    newAncestor.contains(newElement)
}

function createPlaceholderForPermanentElement(permanentElement) {
  const element = document.createElement("meta")
  element.setAttribute("name", "turbo-permanent-placeholder")
  element.setAttribute("content", permanentElement.id)
  return element
}

function createHolder() {
  const host = document.createElement("div")
  host.hidden = true
  document.documentElement.append(host)
  return host.attachShadow({ mode: "closed" })
}

function canHold(element) {
  return (
    typeof element.moveBefore == "function" &&
    element.isConnected &&
    !element.contains(element.getRootNode().activeElement) &&
    canMoveWithoutReconnecting(element)
  )
}

function canMoveWithoutReconnecting(root) {
  return [root, ...root.querySelectorAll("*")].every((element) => {
    const definition = customElements.get(element.getAttribute("is") || element.localName)
    if (definition && !("connectedMoveCallback" in definition.prototype)) return false

    return !element.shadowRoot || [...element.shadowRoot.children].every(canMoveWithoutReconnecting)
  })
}

function replaceByMoving(node, element) {
  try {
    node.parentNode.moveBefore(element, node)
    node.remove()
  } catch {
    node.replaceWith(element)
  }
}
