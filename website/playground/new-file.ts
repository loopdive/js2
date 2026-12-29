// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isNodeProgram } from "./node-programs.js";
import { isSourceName } from "./program-link.js";

interface Files {
  readonly entry: string;
  has(path: string): boolean;
}

/** Sources sit beside the entry. The ready-made Node demos read files below their own directory. */
export function fileToAdd(program: Files, name: string): { path: string } | { error: string } {
  const node = isNodeProgram(program.entry);
  if (!isSourceName(name) && !(node && /^[\w-]+\.(?:txt|json|md|log)$/.test(name)))
    return { error: "Use a simple file name ending in .js, .ts or .py." };
  const path =
    (node ? program.entry.slice(0, -3) + "/" : program.entry.slice(0, program.entry.lastIndexOf("/") + 1)) + name;
  return program.has(path) ? { error: "This file already exists." } : { path };
}

export function bindNewFile(program: Files, add: (path: string) => void): void {
  const button = document.querySelector<HTMLButtonElement>("#new-file")!;
  const dialog = document.querySelector<HTMLDialogElement>("#file-dialog")!;
  const input = dialog.querySelector("input")!;
  const error = dialog.querySelector("output")!;
  button.onclick = () => {
    input.value = "";
    error.textContent = "";
    input.placeholder = isNodeProgram(program.entry)
      ? "data.txt"
      : "helpers" + program.entry.slice(program.entry.lastIndexOf("."));
    dialog.showModal();
  };
  input.oninput = () => (error.textContent = "");
  dialog.querySelector("button[type=button]")!.addEventListener("click", () => dialog.close());
  dialog.querySelector("form")!.onsubmit = (event) => {
    event.preventDefault();
    const next = fileToAdd(program, input.value.trim());
    if ("error" in next) {
      error.textContent = next.error;
      input.focus();
      return;
    }
    dialog.close();
    add(next.path);
  };
}
