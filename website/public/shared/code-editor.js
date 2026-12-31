// A small editor for the pages under /demos/: a text field over its own coloured text, with a mark on one line.
import { element } from "./element.js";
import { highlighted } from "./highlight.js";

export class CodeEditor extends HTMLElement {
  #field = element("textarea", { spellcheck: false, autocapitalize: "off", wrap: "off" });
  #colours = element("pre", { ariaHidden: "true" });
  #mark = element("div", { className: "line-mark", hidden: true });

  connectedCallback() {
    this.#field.setAttribute("aria-label", this.getAttribute("label"));
    this.replaceChildren(this.#mark, this.#colours, this.#field);
    this.#field.addEventListener("input", () => this.#show());
    this.#field.addEventListener("scroll", () => this.#follow());
    this.#field.addEventListener("keydown", (event) => {
      if (event.key === "Escape") this.#field.blur(); // The way out of the field without a mouse, as Tab indents.
      if (event.key !== "Tab" || event.shiftKey) return;
      event.preventDefault();
      this.#insert("    ");
    });
  }

  get value() {
    return this.#field.value;
  }

  set value(text) {
    this.#field.value = text;
    this.#field.scrollTop = 0;
    this.#show();
  }

  /** Puts `after` in the place of the first `before`, scrolls there, and can be undone. False if there is none. */
  replace(before, after) {
    const start = this.value.indexOf(before);
    if (start < 0) return false;
    this.#field.focus({ preventScroll: true });
    this.#field.setSelectionRange(start, start + before.length);
    this.#insert(after);
    const line = this.value.slice(0, start).split("\n").length;
    this.#field.scrollTop = Math.max(0, this.#top(line) - this.clientHeight / 3);
    return true;
  }

  /** Marks `line`, counted from 1; none without one. */
  mark(line) {
    this.#mark.hidden = line === undefined;
    if (line !== undefined) this.#mark.style.top = `${this.#top(line)}px`;
    this.#follow();
  }

  #top(line) {
    const { lineHeight, paddingTop } = getComputedStyle(this.#field);
    return parseFloat(paddingTop) + (line - 1) * parseFloat(lineHeight);
  }

  /** As if typed: only this command keeps the browser's own undo. */
  #insert(text) {
    document.execCommand("insertText", false, text);
  }

  #show() {
    // A last line without text has no height of its own.
    this.#colours.replaceChildren(...highlighted(`${this.value}\n`, this.getAttribute("language")));
    this.#follow();
  }

  #follow() {
    const { scrollLeft, scrollTop } = this.#field;
    this.#colours.style.transform = `translate(${-scrollLeft}px, ${-scrollTop}px)`;
    this.#mark.style.transform = `translateY(${-scrollTop}px)`;
  }
}

customElements.define("code-editor", CodeEditor);
