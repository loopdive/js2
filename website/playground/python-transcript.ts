// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10146) What has been typed and printed in the Python tab. */

/** More would make the page slow. What goes first is the oldest. */
const MOST_CHARACTERS = 200_000;

export class Transcript {
  readonly element = document.createElement("pre");
  private length = 0;

  constructor() {
    this.element.className = "python-transcript";
    this.element.setAttribute("role", "log");
  }

  add(text: string, kind: "typed" | "printed" | "error" | "note"): void {
    const part = document.createElement("span");
    part.className = kind;
    part.textContent = text.slice(-MOST_CHARACTERS);
    this.element.append(part);
    this.length += part.textContent.length;
    while (this.length > MOST_CHARACTERS) {
      const oldest = this.element.firstChild!;
      this.length -= oldest.textContent!.length;
      oldest.remove();
    }
  }

  /** A command, a report or a note starts a line of its own. */
  addLine(text: string, kind: "typed" | "error" | "note"): void {
    const before = this.element.lastChild?.textContent;
    this.add(`${before && !before.endsWith("\n") ? "\n" : ""}${text}\n`, kind);
  }

  clear(): void {
    this.element.replaceChildren();
    this.length = 0;
  }
}
