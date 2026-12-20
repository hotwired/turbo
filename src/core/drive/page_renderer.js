import { activateScriptElement, deactivateNoscriptElements, waitForLoad } from "../../util"
import { Renderer } from "../renderer"

export class PageRenderer extends Renderer {
  #reloadLocation

  static renderElement(currentElement, newElement) {
    if (document.body && newElement instanceof HTMLBodyElement) {
      document.body.replaceWith(newElement)
    } else {
      document.documentElement.appendChild(newElement)
    }
  }

  constructor(currentSnapshot, newSnapshot, isPreview, willRender = true, reloadLocation) {
    super(currentSnapshot, newSnapshot, isPreview, willRender)
    this.#reloadLocation = reloadLocation
  }

  get shouldRender() {
    return this.newSnapshot.isVisitable && this.#hasCompatibleTrackedElements
  }

  get reloadReason() {
    if (!this.newSnapshot.isVisitable) {
      return this.#getReloadReason("turbo_visit_control_is_reload")
    }

    if (!this.#hasCompatibleTrackedElements) {
      return this.#getReloadReason("tracked_element_mismatch")
    }
  }

  async prepareToRender() {
    this.#setLanguage()
    await this.mergeHead()
  }

  async render() {
    if (this.willRender) {
      await this.replaceBody()
    }
  }

  finishRendering() {
    super.finishRendering()
    if (!this.isPreview) {
      this.focusFirstAutofocusableElement()
    }
  }

  get currentHeadSnapshot() {
    return this.currentSnapshot.headSnapshot
  }

  get newHeadSnapshot() {
    return this.newSnapshot.headSnapshot
  }

  get newElement() {
    return this.newSnapshot.element
  }

  async mergeHead() {
    const mergedHeadElements = this.mergeProvisionalElements()
    const newStylesheetElements = this.copyNewHeadStylesheetElements()
    this.copyNewHeadScriptElements()

    await mergedHeadElements
    await newStylesheetElements

    if (this.willRender) {
      this.removeUnusedDynamicStylesheetElements()
    }
  }

  async replaceBody() {
    deactivateNoscriptElements(this.newElement)
    await this.preservingPermanentElements(async () => {
      this.activateNewBody()
      await this.assignNewBody()
    })
  }

  get trackedElementsAreIdentical() {
    return this.currentHeadSnapshot.trackedElementSignature == this.newHeadSnapshot.trackedElementSignature
  }

  async copyNewHeadStylesheetElements() {
    const loadingElements = []
    const stylesheetElements = this.newHeadStylesheetElements
    const hasOnlyDynamicStylesheets = stylesheetElements.length > 0 && stylesheetElements.every(isDynamicStylesheet)
    const insertionPoints = this.willRender && hasOnlyDynamicStylesheets ?
      this.#dynamicStylesheetInsertionPoints :
      undefined

    for (const element of stylesheetElements) {
      loadingElements.push(waitForLoad(element))

      document.head.insertBefore(element, insertionPoints?.get(element) ?? null)
    }

    await Promise.all(loadingElements)
  }

  copyNewHeadScriptElements() {
    for (const element of this.newHeadScriptElements) {
      document.head.appendChild(activateScriptElement(element))
    }
  }

  removeUnusedDynamicStylesheetElements() {
    for (const element of this.unusedDynamicStylesheetElements) {
      document.head.removeChild(element)
    }
  }

  async mergeProvisionalElements() {
    if (this.willRender) {
      const newHeadElements = [...this.newHeadProvisionalElements]

      for (const element of this.currentHeadProvisionalElements) {
        if (!this.isCurrentElementInElementList(element, newHeadElements)) {
          document.head.removeChild(element)
        }
      }

      for (const element of newHeadElements) {
        document.head.appendChild(element)
      }
    } else {
      this.#mergePartialProvisionalElements()
    }
  }

  isCurrentElementInElementList(element, elementList) {
    for (const [index, newElement] of elementList.entries()) {
      // if title element...
      if (element.tagName == "TITLE") {
        if (newElement.tagName != "TITLE") {
          continue
        }
        if (element.innerHTML == newElement.innerHTML) {
          elementList.splice(index, 1)
          return true
        }
      }

      // if any other element...
      if (newElement.isEqualNode(element)) {
        elementList.splice(index, 1)
        return true
      }
    }

    return false
  }

  removeCurrentHeadProvisionalElements() {
    for (const element of this.currentHeadProvisionalElements) {
      document.head.removeChild(element)
    }
  }

  copyNewHeadProvisionalElements() {
    for (const element of this.newHeadProvisionalElements) {
      document.head.appendChild(element)
    }
  }

  activateNewBody() {
    document.adoptNode(this.newElement)
    this.activateNewBodyScriptElements()
  }

  activateNewBodyScriptElements() {
    for (const inertScriptElement of this.newBodyScriptElements) {
      const activatedScriptElement = activateScriptElement(inertScriptElement)
      inertScriptElement.replaceWith(activatedScriptElement)
    }
  }

  async assignNewBody() {
    await this.renderElement(this.currentElement, this.newElement)
  }

  get unusedDynamicStylesheetElements() {
    return this.oldHeadStylesheetElements.filter(isDynamicStylesheet)
  }

  get oldHeadStylesheetElements() {
    return this.currentHeadSnapshot.getStylesheetElementsNotInSnapshot(this.newHeadSnapshot)
  }

  get newHeadStylesheetElements() {
    return this.newHeadSnapshot.getStylesheetElementsNotInSnapshot(this.currentHeadSnapshot)
  }

  get newHeadScriptElements() {
    return this.newHeadSnapshot.getScriptElementsNotInSnapshot(this.currentHeadSnapshot)
  }

  get currentHeadProvisionalElements() {
    return this.currentHeadSnapshot.provisionalElements
  }

  get newHeadProvisionalElements() {
    return this.newHeadSnapshot.provisionalElements
  }

  get newBodyScriptElements() {
    return this.newElement.querySelectorAll("script")
  }

  // Private

  get #dynamicStylesheetInsertionPoints() {
    const insertionPoints = new Map()
    const currentElements = this.currentHeadSnapshot.detailsByOuterHTML
    const liveStylesheets = [...document.head.querySelectorAll(":scope > style, :scope > link[rel~=stylesheet]")]
    if (new Set(liveStylesheets.map((element) => element.outerHTML)).size !== liveStylesheets.length) return

    const removedStylesheets = new Set(this.unusedDynamicStylesheetElements)
    const retainedStylesheets = liveStylesheets.filter((element) => !removedStylesheets.has(element))
    const incomingElements = Object.entries(this.newHeadSnapshot.detailsByOuterHTML).reverse()
    let followingStylesheet = null
    let hasUntrackedFollowingStylesheet = false

    // Match retained stylesheets from the end so insertions cannot cross extra styles in the live head.
    for (const [outerHTML, { type, tracked, elements: [element, duplicate] }] of incomingElements) {
      if (type !== "stylesheet") continue
      if (duplicate) return

      const currentElement = currentElements[outerHTML]?.elements[0]
      if (currentElement) {
        if (retainedStylesheets.pop() !== currentElement) return

        // A cached head can include untracked styles added by the application.
        if (!tracked && !isDynamicStylesheet(currentElement)) hasUntrackedFollowingStylesheet = true
        followingStylesheet = currentElement
      } else if (followingStylesheet) {
        if (hasUntrackedFollowingStylesheet) return
        insertionPoints.set(element, followingStylesheet)
      }
    }

    return insertionPoints
  }

  get #hasCompatibleTrackedElements() {
    if (this.willRender) {
      return this.trackedElementsAreIdentical
    } else {
      const currentElements = this.currentHeadSnapshot.detailsByOuterHTML
      return Object.entries(this.newHeadSnapshot.detailsByOuterHTML).every(([outerHTML, { tracked }]) => {
        return !tracked || outerHTML in currentElements
      })
    }
  }

  #getReloadReason(reason) {
    const reloadReason = { reason }
    if (this.#reloadLocation) {
      reloadReason.context = { location: this.#reloadLocation }
    }
    return reloadReason
  }

  #setLanguage() {
    const { documentElement } = this.currentSnapshot
    const { dir, lang } = this.newSnapshot

    if (lang || (!this.willRender && lang !== null)) {
      documentElement.setAttribute("lang", lang)
    } else if (this.willRender) {
      documentElement.removeAttribute("lang")
    }
    if (dir || (!this.willRender && dir !== null)) {
      documentElement.setAttribute("dir", dir)
    } else if (this.willRender) {
      documentElement.removeAttribute("dir")
    }
  }

  #mergePartialProvisionalElements() {
    const currentElements = this.#getProvisionalElementsInDocumentOrder(this.currentHeadSnapshot)
    const suppliedElements = this.#getProvisionalElementsInDocumentOrder(this.newHeadSnapshot)
    const unusedElements = [...currentElements]
    const mergedElements = suppliedElements.map((element) => {
      const index = unusedElements.findIndex((currentElement) => currentElement.isEqualNode(element))
      return index < 0 ? element : unusedElements.splice(index, 1)[0]
    })

    for (const element of unusedElements) {
      if (suppliedElements.some((suppliedElement) => this.#hasSameProvisionalElementIdentity(element, suppliedElement))) {
        document.head.removeChild(element)
      }
    }

    const currentSuppliedElements = currentElements.filter((element) => mergedElements.includes(element))
    const hasCorrectOrder = currentSuppliedElements.length === mergedElements.length &&
      currentSuppliedElements.every((element, index) => element === mergedElements[index])

    if (!hasCorrectOrder) {
      for (const element of mergedElements) {
        document.head.appendChild(element)
      }
    }
  }

  #getProvisionalElementsInDocumentOrder(headSnapshot) {
    const elements = headSnapshot.provisionalElements
    return headSnapshot.children.filter((element) => elements.includes(element))
  }

  #hasSameProvisionalElementIdentity(element, otherElement) {
    if (element.tagName === otherElement.tagName) {
      switch (element.tagName) {
        case "TITLE":
        case "BASE":
          return true
        case "META": {
          const attribute = ["name", "property", "http-equiv", "itemprop"].find((name) => {
            return element.hasAttribute(name) && otherElement.hasAttribute(name)
          })
          let hasSameName
          if (attribute === "http-equiv") {
            hasSameName = element.httpEquiv.toLowerCase() === otherElement.httpEquiv.toLowerCase()
          } else if (attribute) {
            hasSameName = element.getAttribute(attribute) === otherElement.getAttribute(attribute)
          } else {
            hasSameName = element.hasAttribute("charset") && otherElement.hasAttribute("charset")
          }
          return hasSameName && (element.getAttribute("media") || "") === (otherElement.getAttribute("media") || "")
        }
        case "LINK": {
          const relations = [...element.relList].map((relation) => relation.toLowerCase())
          const otherRelations = [...otherElement.relList].map((relation) => relation.toLowerCase())
          if (["canonical", "manifest"].some((relation) => relations.includes(relation) && otherRelations.includes(relation))) {
            return true
          } else if (relations.includes("icon") && otherRelations.includes("icon")) {
            return ["type", "sizes", "media"].every((name) => {
              return (element.getAttribute(name) || "") === (otherElement.getAttribute(name) || "")
            })
          } else if (
            relations.includes("alternate") && otherRelations.includes("alternate") &&
            element.hasAttribute("hreflang") && otherElement.hasAttribute("hreflang")
          ) {
            // The language versions of a page form one group: a response that names any replaces them all.
            return ["type", "media"].every((name) => {
              return (element.getAttribute(name) || "") === (otherElement.getAttribute(name) || "")
            })
          }
        }
      }
    }
    return false
  }
}

function isDynamicStylesheet(element) {
  return element.getAttribute("data-turbo-track") === "dynamic"
}
