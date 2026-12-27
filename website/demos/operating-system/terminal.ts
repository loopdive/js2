// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10099) The terminal: a text that grows, and a line to type in. */
import { element } from "../../public/shared/element.js";

/** So many lines stay: a program can print in a loop. */
const MOST_ENTRIES = 500;

export interface TerminalUser {
  run(line: string): Promise<void>;
  interrupt(): void;
  completions(line: string): string[];
}

export class Terminal {
  private readonly output = element("div", { className: "output", role: "log" });
  private readonly field = element("input", {
    ariaLabel: "Command",
    autocomplete: "off",
    autocapitalize: "off",
    spellcheck: false,
  });
  private readonly line = element("form", { className: "line" }, "$ ", this.field);
  private readonly before: string[] = [];
  private at = 0;
  private isBusy = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly user: TerminalUser,
  ) {
    root.append(this.output, this.line);
    root.addEventListener("click", () => {
      if (getSelection()?.isCollapsed) this.field.focus({ preventScroll: true });
    });
    this.line.addEventListener("submit", (event: SubmitEvent) => {
      event.preventDefault();
      void this.enter(this.field.value);
    });
    this.field.addEventListener("keydown", (event: KeyboardEvent) => this.onKey(event));
  }

  print(text: string, className = ""): void {
    this.output.append(element("div", { className, textContent: text.replace(/\n$/, "") }));
    while (this.output.childElementCount > MOST_ENTRIES) this.output.firstChild!.remove();
    this.root.scrollTop = this.root.scrollHeight;
  }

  clear(): void {
    this.output.replaceChildren();
  }

  /** Runs `line` as if the visitor had typed it. */
  async enter(line: string): Promise<void> {
    if (this.isBusy) return;
    this.isBusy = true;
    this.field.value = "";
    this.print(`$ ${line}`, "typed");
    if (line.trim() !== "" && line !== this.before.at(-1)) this.before.push(line);
    this.at = this.before.length;
    this.line.classList.add("busy");
    await this.user.run(line);
    this.line.classList.remove("busy");
    this.isBusy = false;
    this.root.scrollTop = this.root.scrollHeight;
  }

  private onKey(event: KeyboardEvent): void {
    const { key, ctrlKey } = event;
    if (ctrlKey && key === "c" && this.field.selectionStart === this.field.selectionEnd) {
      if (this.isBusy) this.user.interrupt();
      else this.field.value = "";
    } else if (key === "ArrowUp" || key === "ArrowDown") {
      this.at = Math.max(0, Math.min(this.before.length, this.at + (key === "ArrowUp" ? -1 : 1)));
      this.field.value = this.before[this.at] ?? "";
    } else if (key === "Tab" && !event.shiftKey && this.field.value !== "") this.complete();
    else return;
    event.preventDefault();
  }

  private complete(): void {
    const { value } = this.field;
    const found = this.user.completions(value);
    if (found.length === 0) return;
    let common = found[0]!;
    while (!found.every((name) => name.startsWith(common))) common = common.slice(0, -1);
    const typed = /[^\s|>]*$/.exec(value)![0];
    if (found.length > 1 && common === typed) this.print(found.join("  "), "note");
    this.field.value = value.slice(0, value.length - typed.length) + common + (found.length === 1 ? " " : "");
  }
}
