// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10146) Where a command is typed in the Python tab. */
import { needsMore } from "../../src/frontend/python/interactive/input.js";

const INDENT = "    ";
const MOST_ROWS = 12;

export class CommandLine {
  readonly element = document.createElement("textarea");
  private readonly history: string[] = [];
  /** The place in the history that is shown; behind its end is what is being typed. */
  private place = 0;
  private draft = "";

  /** `submit` returns whether it takes the command. */
  constructor(private readonly submit: (command: string) => boolean) {
    const { element } = this;
    element.rows = 1;
    element.spellcheck = false;
    element.autocapitalize = "off";
    element.setAttribute("autocomplete", "off");
    element.setAttribute("aria-label", "Python command");
    element.addEventListener("input", () => this.fit());
    element.addEventListener("keydown", (event) => {
      if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      if (this.handles(event.key, event.shiftKey)) event.preventDefault();
    });
  }

  /** Runs what is typed. */
  run(): void {
    const { value } = this.element;
    if (!value.trim() || !this.submit(value)) return;
    if (value !== this.history.at(-1)) this.history.push(value);
    this.place = this.history.length;
    this.show("");
  }

  private handles(key: string, isShifted: boolean): boolean {
    const { value, selectionStart, selectionEnd } = this.element;
    if (key === "Enter") {
      // In the middle it breaks the line, as in an editor.
      if (isShifted || value.slice(selectionEnd).trim() || needsMore(value)) this.breakLine();
      else this.run();
      return true;
    }
    if (isShifted || selectionStart !== selectionEnd) return false;
    const line = value.slice(value.lastIndexOf("\n", selectionStart - 1) + 1, selectionStart);
    const isIndenting = line.length < selectionStart && !line.trim();
    if (key === "Tab" && isIndenting) this.insert(INDENT);
    else if (key === "Backspace" && isIndenting && line.endsWith(INDENT)) this.insert("", INDENT.length);
    else if (key === "ArrowUp" && line.length === selectionStart) return this.go(-1);
    else if (key === "ArrowDown" && !value.includes("\n", selectionEnd)) return this.go(1);
    else return false;
    return true;
  }

  private breakLine(): void {
    const { value, selectionStart } = this.element;
    const line = value.slice(value.lastIndexOf("\n", selectionStart - 1) + 1, selectionStart);
    this.insert(`\n${/^[ \t]*/.exec(line)![0]}${/:\s*(?:#.*)?$/.test(line) ? INDENT : ""}`);
  }

  /** Puts `text` in place of the selection and the `count` characters before it. */
  private insert(text: string, count = 0): void {
    const { selectionStart, selectionEnd } = this.element;
    this.element.setRangeText(text, selectionStart - count, selectionEnd, "end");
    this.fit();
  }

  private go(step: 1 | -1): boolean {
    const { history, place } = this;
    const next = place + step;
    if (next < 0 || next > history.length) return false;
    if (place === history.length) this.draft = this.element.value;
    this.place = next;
    this.show(history[next] ?? this.draft);
    return true;
  }

  private show(text: string): void {
    this.element.value = text;
    this.fit();
  }

  private fit(): void {
    this.element.rows = Math.min(this.element.value.split("\n").length, MOST_ROWS);
  }
}
