// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10146) What has been typed and printed in the Python tab. */

/** More would make the page slow. What goes first is the oldest. */
export const MOST_CHARACTERS = 50_000;

type Kind = "typed" | "printed" | "error" | "note";

export class Transcript {
  readonly element = document.createElement("pre");
  private length = 0;
  /** Printed, and shown with the next frame. */
  private waiting = "";
  /** Who reads something further up is left there. */
  private isAtEnd = true;
  /** Where the end was. The event of a scroll there comes later, when the element can have another height. */
  private end = 0;

  constructor() {
    const { element } = this;
    element.className = "python-transcript";
    element.tabIndex = 0;
    element.setAttribute("role", "log");
    element.setAttribute("aria-label", "Python output");
    element.addEventListener("scroll", () => {
      const { scrollTop, scrollHeight, clientHeight } = element;
      this.isAtEnd = scrollTop === this.end || scrollHeight - scrollTop - clientHeight < 10;
    });
    new ResizeObserver(() => this.follow()).observe(element);
  }

  print(text: string): void {
    if (!this.waiting) requestAnimationFrame(() => this.catchUp());
    this.waiting = `${this.waiting}${text}`.slice(-MOST_CHARACTERS);
  }

  /** A command, a report or a note starts a line of its own. */
  addLine(text: string, kind: Exclude<Kind, "printed">): void {
    this.catchUp();
    const before = this.element.lastChild?.textContent;
    this.isAtEnd ||= kind === "typed";
    this.add(`${before && !before.endsWith("\n") ? "\n" : ""}${text}\n`, kind);
  }

  clear(): void {
    this.waiting = "";
    this.element.replaceChildren();
    this.length = 0;
  }

  /** Shows now what waits for the next frame. */
  catchUp(): void {
    if (this.waiting) this.add(this.waiting, "printed");
    this.waiting = "";
  }

  private add(text: string, kind: Kind): void {
    const part = document.createElement("span");
    part.className = kind;
    part.textContent = text;
    this.element.append(part);
    this.length += text.length;
    this.shorten();
    this.follow();
  }

  private shorten(): void {
    while (this.length > MOST_CHARACTERS) {
      const oldest = this.element.firstChild!;
      const text = oldest.textContent!;
      const excess = this.length - MOST_CHARACTERS;
      if (text.length <= excess) oldest.remove();
      else oldest.textContent = text.slice(excess);
      this.length -= Math.min(text.length, excess);
    }
  }

  private follow(): void {
    if (!this.isAtEnd) return;
    this.element.scrollTop = this.element.scrollHeight;
    this.end = this.element.scrollTop;
  }
}
