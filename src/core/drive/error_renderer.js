import { activateScriptElement, deactivateNoscriptElements } from "../../util"
import { Renderer } from "../renderer"

export class ErrorRenderer extends Renderer {
  static renderElement(currentElement, newElement) {
    const { documentElement, body } = document

    documentElement.replaceChild(newElement, body)
  }

  async render() {
    this.#setLanguage()
    await this.preservingPermanentElements(() => {
      this.replaceHeadAndBody()
      this.activateScriptElements()
    })
  }

  replaceHeadAndBody() {
    const { documentElement, head } = document
    deactivateNoscriptElements(this.newHead)
    deactivateNoscriptElements(this.newElement)
    documentElement.replaceChild(this.newHead, head)
    this.renderElement(this.currentElement, this.newElement)
  }

  activateScriptElements() {
    for (const replaceableElement of this.scriptElements) {
      const parentNode = replaceableElement.parentNode
      if (parentNode) {
        const element = activateScriptElement(replaceableElement)
        parentNode.replaceChild(element, replaceableElement)
      }
    }
  }

  get newHead() {
    return this.newSnapshot.headSnapshot.element
  }

  get scriptElements() {
    return document.documentElement.querySelectorAll("script")
  }

  // Private

  #setLanguage() {
    const { documentElement } = this.currentSnapshot

    for (const attribute of ["lang", "dir"]) {
      const value = this.newSnapshot[attribute]
      if (value) {
        documentElement.setAttribute(attribute, value)
      } else {
        documentElement.removeAttribute(attribute)
      }
    }
  }
}
