// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10042) Makes a program that a page shows editable: buttons edit it in place, run it, and open it in the playground.
 * The editor and the compiler load on first use.
 */
import "./snippet.css";
import { programLink, type LinkedProgram } from "./program-link.js";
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

/** One file of the program: a `<pre data-snippet="name.js">`, in whose place the editor comes. */
class SnippetFile {
  readonly name: string;
  private editor: Promise<SnippetEditor> | undefined;
  private value: () => string;

  constructor(
    private readonly code: HTMLPreElement,
    private readonly onRun: () => void,
  ) {
    this.name = code.dataset.snippet!;
    const original = code.textContent!.trim();
    this.value = () => original;
  }

  get text(): string {
    return this.value();
  }

  async edit(): Promise<SnippetEditor> {
    this.editor ??= this.createEditor();
    try {
      return await this.editor;
    } catch (error) {
      this.editor = undefined;
      throw error;
    }
  }

  private async createEditor(): Promise<SnippetEditor> {
    const { createSnippetEditor } = await import("./snippet-editor.js");
    const { code } = this;
    const frame = element("div", { className: "snippet-editor" });
    const host = element("div", {});
    frame.append(host);
    const { padding, borderRadius } = getComputedStyle(code);
    Object.assign(frame.style, { padding, borderRadius });
    // On the homepage the column is as wide as its code.
    host.style.containIntrinsicWidth = `min(${code.offsetWidth}px, 100vw - 40px)`;
    code.after(frame);
    const shown = { fileName: this.name, text: this.text, code: code.querySelector("code") ?? code };
    const editor = createSnippetEditor(host, shown, this.onRun);
    code.hidden = true;
    this.value = editor.value;
    return editor;
  }
}

export class Snippet {
  private readonly files: readonly SnippetFile[];
  private readonly editButton = element("button", { type: "button", textContent: "Edit" });
  private readonly status = element("span", { role: "status" });
  private readonly output = element("div", { className: "snippet-output", hidden: true });

  /** `root` holds a `<pre data-snippet="name.js">` for each file, the one that starts the program first. */
  constructor(root: HTMLElement) {
    root.classList.add("snippet");
    const codes = [...root.querySelectorAll<HTMLPreElement>("pre[data-snippet]")];
    this.files = codes.map((code) => new SnippetFile(code, () => this.run()));

    const runButton = element("button", { type: "button", textContent: "Run" });
    const link = element("a", { textContent: "Open in playground", target: "_blank", rel: "noopener" });
    const updateLink = (): void => void (link.href = programLink(playground, this.program()));
    updateLink();
    runButton.addEventListener("click", () => this.run());
    this.editButton.addEventListener("click", () => void this.edit(this.files[0]));
    codes.forEach((code, at) =>
      code.addEventListener("click", () => {
        if (getSelection()?.isCollapsed) void this.edit(this.files[at]); // Selecting text to copy it is no wish to edit.
      }),
    );
    // Whatever way the link is opened, one of these comes first.
    for (const event of ["pointerdown", "focus", "keydown"]) link.addEventListener(event, updateLink);

    const bar = element("div", { className: "snippet-bar" });
    bar.append(runButton, this.editButton, link, this.status);
    root.append(bar, this.output);
  }

  /** Puts all files into editors, and the cursor into that of `chosen`. */
  async edit(chosen?: SnippetFile): Promise<void> {
    try {
      await Promise.all(this.files.map((file) => file.edit()));
      this.editButton.remove();
      (await chosen?.edit())?.focus();
    } catch {
      this.status.textContent = "The editor did not load.";
    }
  }

  private program(): LinkedProgram {
    return Object.fromEntries(this.files.map(({ name, text }) => [name, text]));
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
    runSnippet(this.program(), (message) => {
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
