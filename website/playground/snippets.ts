// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10042) Makes the code on a page of the website editable: each `<pre data-snippet="name.js">` gets buttons that edit it
 * in place, run it, and open it in the playground. The editor and the compiler load on first use.
 */
import "./snippets.css";
import { programLink } from "./program-link.js";
import type { SnippetEditor } from "./snippet-editor.js";
import { runSnippet } from "./snippet-runner.js";

/** From this script, which the published site has in a folder beside the playground's. */
const PLAYGROUND = "../playground/";
const playground = new URL(PLAYGROUND, import.meta.url).href;

function element<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  properties: Partial<HTMLElementTagNameMap[Tag]>,
): HTMLElementTagNameMap[Tag] {
  return Object.assign(document.createElement(tag), properties);
}

class Snippet {
  private readonly fileName: string;
  private readonly editButton = element("button", { type: "button", textContent: "Edit" });
  private readonly status = element("span", { role: "status" });
  private readonly output = element("div", { className: "snippet-output", hidden: true });
  private editor: Promise<SnippetEditor> | undefined;
  private text: () => string;

  constructor(private readonly code: HTMLPreElement) {
    this.fileName = code.dataset.snippet!;
    const original = code.textContent!.trim();
    this.text = () => original;

    const runButton = element("button", { type: "button", textContent: "Run" });
    const link = element("a", { textContent: "Open in playground", target: "_blank", rel: "noopener" });
    const updateLink = (): void => {
      link.href = programLink(playground, { fileName: this.fileName, text: this.text() });
    };
    updateLink();
    runButton.addEventListener("click", () => this.run());
    this.editButton.addEventListener("click", () => void this.edit());
    code.addEventListener("click", () => {
      if (getSelection()?.isCollapsed) void this.edit(); // Selecting text to copy it is no wish to edit.
    });
    // Whatever way the link is opened, one of these comes first.
    for (const event of ["pointerdown", "focus", "keydown"]) link.addEventListener(event, updateLink);

    const bar = element("div", { className: "snippet-bar" });
    bar.append(runButton, this.editButton, link, this.status);
    const root = element("div", { className: "snippet" });
    root.style.margin = getComputedStyle(code).margin;
    code.style.margin = "0";
    code.replaceWith(root);
    root.append(code, bar, this.output);
  }

  private async edit(): Promise<void> {
    this.editor ??= this.createEditor();
    try {
      (await this.editor).focus();
    } catch {
      this.editor = undefined;
      this.status.textContent = "The editor did not load.";
    }
  }

  private async createEditor(): Promise<SnippetEditor> {
    const { createSnippetEditor } = await import("./snippet-editor.js");
    const { code } = this;
    const frame = element("div", { className: "snippet-editor" });
    const host = element("div", {});
    frame.append(host);
    const { padding, borderRadius } = getComputedStyle(code);
    // On the homepage the column is as wide as its code.
    Object.assign(frame.style, { padding, borderRadius, minWidth: `min(${code.offsetWidth}px, 100vw - 40px)` });
    code.after(frame);
    const language = this.fileName.endsWith(".ts") ? "typescript" : "javascript";
    const looks = { text: this.text(), code: code.querySelector("code") ?? code, language, label: this.fileName };
    const editor = createSnippetEditor(host, looks, () => this.run());
    code.hidden = true;
    this.editButton.remove();
    this.text = editor.value;
    return editor;
  }

  private run(): void {
    const { output, status } = this;
    output.hidden = true;
    output.classList.remove("is-error");
    output.textContent = "";
    status.textContent = "Loading the compiler …";
    const print = (text: string): void => {
      output.textContent += `${output.textContent ? "\n" : ""}${text}`;
      output.hidden = false;
    };
    runSnippet(this.text(), (message) => {
      if (message.kind === "compiling") status.textContent = "Compiling …";
      else if (message.kind === "running") status.textContent = "Running …";
      else if (message.kind === "line") print(message.text);
      else if (message.kind === "done")
        status.textContent = `Compiled in ${Math.round(message.compileTime)} ms${output.hidden ? ", prints nothing" : ""}`;
      else {
        status.textContent = "";
        output.classList.add("is-error");
        print(message.text);
      }
    });
  }
}

for (const code of document.querySelectorAll<HTMLPreElement>("pre[data-snippet]")) new Snippet(code);
