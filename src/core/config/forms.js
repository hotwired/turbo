import { cancelEvent } from "../../util"

const submitter = {
  "aria-disabled": {
    beforeSubmit: submitter => {
      submitter.setAttribute("aria-disabled", "true")
      submitter.addEventListener("click", cancelEvent)
    },

    afterSubmit: submitter => {
      submitter.removeAttribute("aria-disabled")
      submitter.removeEventListener("click", cancelEvent)
    }
  },

  "disabled": {
    beforeSubmit: submitter => submitter.disabled = true,
    afterSubmit: submitter => submitter.disabled = false
  }
}

class Config {
  #submitter = null

  constructor(config) {
    Object.assign(this, config)
  }

  get submitter() {
    return this.#submitter
  }

  set submitter(value) {
    this.#submitter = submitter[value] || value
  }
}

/**
 * @callback ConfirmMethod
 * @param {string} message The value of the `data-turbo-confirm` attribute
 * @param {HTMLFormElement} formElement The `<form>` element that is submitting
 * @param {HTMLButtonElement | HTMLInputElement} [submitter] The element
 * responsible for submitting the `<form>` element
 * @returns {boolean | Promise<boolean>} Whether the submission should proceed
 */

/**
 * @typedef {Object} FormsConfig
 * @property {ConfirmMethod} [confirm] The method that is called by forms and
 * submitters decorated with `data-turbo-confirm`, and by links that also have
 * `data-turbo-method` or `data-turbo-stream`. The default is the browser's
 * built in `confirm`.
 */

/** @type {Config & FormsConfig} */
export const forms = new Config({
  mode: "on",
  submitter: "disabled"
})
