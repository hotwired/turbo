export class Bardo {
  #holder = null
  #markers = new Map()

  static async preservingPermanentElements(delegate, permanentElementMap, callback) {
    const bardo = new this(delegate, permanentElementMap)
    bardo.enter()
    try {
      await callback()
    } catch (error) {
      bardo.release()
      throw error
    }
    bardo.leave()
  }

  constructor(delegate, permanentElementMap) {
    this.delegate = delegate
    this.permanentElementMap = withoutNestedPairs(permanentElementMap)
  }

  enter() {
    for (const id in this.permanentElementMap) {
      const [currentPermanentElement, newPermanentElement] = this.permanentElementMap[id]
      this.delegate.enteringBardo(currentPermanentElement, newPermanentElement)
      if (this.replaceNewPermanentElementWithPlaceholder(newPermanentElement)) {
        this.holdCurrentPermanentElement(currentPermanentElement)
      }
    }
  }

  leave() {
    for (const id in this.permanentElementMap) {
      const [currentPermanentElement] = this.permanentElementMap[id]
      this.replaceCurrentPermanentElementWithClone(currentPermanentElement)
      this.replacePlaceholderWithPermanentElement(currentPermanentElement)
      this.delegate.leavingBardo(currentPermanentElement)
    }
    this.#holder?.host.remove()
  }

  release() {
    for (const [permanentElement, marker] of this.#markers) {
      if (marker.parentNode) {
        moveBefore(marker.parentNode, permanentElement, marker)
        marker.remove()
      }
    }
    this.#holder?.host.remove()
  }

  replaceNewPermanentElementWithPlaceholder(permanentElement) {
    if (permanentElement.parentNode) {
      const placeholder = createPlaceholderForPermanentElement(permanentElement)
      permanentElement.replaceWith(placeholder)
      return true
    } else {
      return false
    }
  }

  // Keep the current element in the document while the new content replaces
  // the old, so that the browser keeps its state: a loaded iframe, a running
  // animation, an open popover, or a custom element that implements
  // connectedMoveCallback(). A marker keeps its place in the old content, for
  // the clone that the snapshot cache sees.
  holdCurrentPermanentElement(permanentElement) {
    if (this.delegate.canHoldPermanentElements && canHold(permanentElement) && !this.#isWithinPermanentElement(permanentElement)) {
      this.#holder ??= createHolder()
      const marker = document.createComment("turbo-permanent")
      permanentElement.before(marker)

      try {
        this.#holder.moveBefore(permanentElement, null)
        this.#markers.set(permanentElement, marker)
      } catch {
        marker.remove()
      }
    }
  }

  replaceCurrentPermanentElementWithClone(permanentElement) {
    const clone = permanentElement.cloneNode(true)
    const marker = this.#markers.get(permanentElement)

    if (marker) {
      marker.replaceWith(clone)
    } else {
      permanentElement.replaceWith(clone)
    }
  }

  replacePlaceholderWithPermanentElement(permanentElement) {
    const placeholder = this.getPlaceholderById(permanentElement.id)

    if (placeholder && this.#markers.has(permanentElement)) {
      moveBefore(placeholder.parentNode, permanentElement, placeholder)
      placeholder.remove()
    } else {
      placeholder?.replaceWith(permanentElement)
    }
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

// The holder is a shadow root, so that MutationObservers of the document (and
// Stimulus) see one removal and one addition, as when the element is inserted.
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
    // Moving the focused element into the holder crashes the page in Chrome
    !element.contains(element.getRootNode().activeElement) &&
    // Custom elements that do not implement connectedMoveCallback() are
    // disconnected and connected on each move. Moving them in and out of the
    // holder would do that twice, instead of once.
    canMoveWithoutReconnecting(element)
  )
}

// Checks the element, its descendants, and the elements in their open shadow
// roots. Closed shadow roots cannot be checked.
function canMoveWithoutReconnecting(root) {
  return [root, ...root.querySelectorAll("*")].every((element) => {
    const definition = customElements.get(element.getAttribute("is") || element.localName)
    if (definition && !("connectedMoveCallback" in definition.prototype)) return false

    return !element.shadowRoot || [...element.shadowRoot.children].every(canMoveWithoutReconnecting)
  })
}

function moveBefore(parentNode, node, referenceNode) {
  try {
    parentNode.moveBefore(node, referenceNode)
  } catch {
    parentNode.insertBefore(node, referenceNode)
  }
}
