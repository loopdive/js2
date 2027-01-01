// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10146) Where a command is typed in the Python tab. */
import { isOpen } from "../../packages/frontend-python/src/interactive/input.js";

const INDENT = "    ";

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

  get hasSelection(): boolean {
    return this.element.selectionStart !== this.element.selectionEnd;
  }

  /** The line that the cursor is in, up to the cursor. */
  private get lineBefore(): string {
    const { value, selectionStart } = this.element;
    return value.slice(value.lastIndexOf("\n", selectionStart - 1) + 1, selectionStart);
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
      this.enter(isShifted);
      return true;
    }
    if (isShifted || this.hasSelection) return false;
    const line = this.lineBefore;
    const isIndenting = line.length < selectionStart && !line.trim();
    if (key === "Tab" && isIndenting) this.insert(INDENT);
    else if (key === "Backspace" && isIndenting && line.endsWith(INDENT)) this.insert("", INDENT.length);
    else if (key === "ArrowUp" && line.length === selectionStart) return this.go(-1);
    else if (key === "ArrowDown" && !value.includes("\n", selectionEnd)) return this.go(1);
    else return false;
    return true;
  }

  /** Runs a whole command, else goes on with another line. */
  private enter(isShifted: boolean): void {
    const { element } = this;
    const { value, selectionEnd } = element;
    // In the middle of several lines it breaks the line, as in an editor.
    if (isShifted || (value.includes("\n") && value.slice(selectionEnd).trim())) return this.breakLine();
    if (!isOpen(value)) return this.run();
    if (value.slice(selectionEnd).trim()) element.setSelectionRange(value.length, value.length);
    this.breakLine();
  }

  private breakLine(): void {
    const line = this.lineBefore;
    this.insert(`\n${/^[ \t]*/.exec(line)![0]}${/:\s*(?:#.*)?$/.test(line) ? INDENT : ""}`);
  }

  /** Puts `text` in place of the selection and the `count` characters before it, in a way that the browser can undo. */
  private insert(text: string, count = 0): void {
    const { element } = this;
    const { selectionStart, selectionEnd } = element;
    element.setSelectionRange(selectionStart - count, selectionEnd);
    const isDone = document.execCommand?.(text ? "insertText" : "delete", false, text);
    if (!isDone) element.setRangeText(text, selectionStart - count, selectionEnd, "end");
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

  /** As high as its text; the style sheet has the limit. */
  private fit(): void {
    const { element } = this;
    const { style, offsetHeight, clientHeight } = element;
    style.height = "auto";
    style.height = `${element.scrollHeight + offsetHeight - clientHeight}px`;
    if (element.selectionEnd === element.value.length) element.scrollTop = element.scrollHeight;
  }
}
