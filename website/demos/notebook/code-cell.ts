// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The cells on the page: a text, or code that can be changed with what it printed. */
import { CodeEditor } from "../../public/shared/code-editor.js";
import { element } from "../../public/shared/element.js";
import type { Cell } from "./notebook.js";

export interface CellView {
  readonly node: HTMLElement;
  clear(): void;
  print(line: string): void;
  fail(message: string, line: number): void;
}

export function cellView(cell: Cell): CellView {
  if (cell.kind === "text")
    return { node: section(...cell.text.split("\n\n").map(paragraph)), clear() {}, print() {}, fail() {} };
  const printed = element("pre", { className: "printed", hidden: true });
  const language = cell.kind === "python" ? "Python" : `TypeScript, ${cell.name}`;
  const field = editor(cell, language);
  const write = (text: string): void => {
    printed.hidden = false;
    printed.textContent += text;
    printed.scrollTop = printed.scrollHeight;
  };
  return {
    node: section(element("h3", { textContent: language }), field, printed),
    clear() {
      field.mark();
      printed.hidden = true;
      printed.classList.remove("error");
      printed.textContent = "";
    },
    print: (line) => write(`${line}\n`),
    fail(message, line) {
      printed.classList.add("error");
      field.mark(line);
      write(`Line ${line}: ${message}\n`);
    },
  };
}

/** Of the editor, in pixels: `code-editor.css`. */
const LINE_HEIGHT = 20;
const PADDING = 13;

const section = (...children: Node[]): HTMLElement => element("section", { className: "cell" }, ...children);

const paragraph = (text: string): HTMLElement =>
  text.startsWith("## ")
    ? element("h2", { textContent: text.slice(3) })
    : element("p", { textContent: text.replaceAll("\n", " ") });

/** As high as its text, which the page scrolls. */
function editor(cell: Cell, label: string): CodeEditor {
  const field = new CodeEditor();
  field.setAttribute("language", cell.kind === "python" ? "py" : "ts");
  field.setAttribute("label", label);
  const fit = (): void => {
    cell.text = field.value;
    field.style.height = `${cell.text.split("\n").length * LINE_HEIGHT + 2 * PADDING}px`;
    field.mark();
  };
  field.addEventListener("input", fit);
  field.value = cell.text;
  fit();
  return field;
}
