// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10099) The files beside the terminal: the text of one in an editor, and what its code may do. */
import { element } from "../../public/shared/element.js";
import type { SnippetEditor } from "../../playground/snippet-editor.js";
import type { Disk } from "./disk.js";
import { isGranted, PERMISSIONS } from "./permissions.js";

/** How long the visitor has to stop typing before the text goes to the disk, in milliseconds. */
const PAUSE = 700;

const LANGUAGES: Readonly<Record<string, string>> = { js: "javascript", ts: "typescript", py: "python" };

export class FilesView {
  private readonly list = element("select", { ariaLabel: "File" });
  private readonly permissions = element("div", { className: "permissions" });
  private readonly host = element("div", { className: "editor" });
  private open: { path: string; editor: SnippetEditor } | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private opened = 0;

  constructor(
    root: HTMLElement,
    private readonly disk: () => Disk,
    private readonly onRun: (path: string) => void,
  ) {
    this.list.addEventListener("change", () => void this.edit(this.list.value));
    root.append(this.list, this.permissions, this.host);
  }

  async edit(path: string): Promise<void> {
    this.save();
    const turn = ++this.opened;
    const { createSnippetEditor } = await import("../../playground/snippet-editor.js");
    if (turn !== this.opened) return;
    this.open?.editor.dispose();
    const text = this.disk().text(path);
    const language = LANGUAGES[path.split(".").pop()!] ?? "plaintext";
    const editor = createSnippetEditor(this.host, { text, code: this.host, language, label: path }, () => {
      this.save();
      this.onRun(path);
    });
    editor.onChange(() => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.save(), PAUSE);
    });
    this.open = { path, editor };
    this.show();
  }

  /** The disk has changed, perhaps the file that is open. */
  refresh(path?: string): void {
    if (path !== undefined && path === this.open?.path) {
      if (!this.disk().paths.includes(path)) return void this.edit(this.disk().paths[0]!);
      if (this.disk().text(path) !== this.open.editor.value()) {
        // A program or a button wrote it: what the editor still has to save is older.
        this.forgetChange();
        return void this.edit(path);
      }
    }
    this.show();
  }

  private forgetChange(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** Writes what the visitor has just typed, if it is not on the disk yet. */
  save(): void {
    if (this.timer === undefined || !this.open) return;
    this.forgetChange();
    const { path, editor } = this.open;
    if (this.disk().paths.includes(path)) this.disk().write(path, editor.value());
  }

  private show(): void {
    const disk = this.disk();
    const path = this.open?.path;
    this.list.replaceChildren(...disk.paths.map((each) => element("option", { value: each, textContent: each })));
    if (path === undefined) return;
    this.list.value = path;
    if (path.startsWith("home/")) return this.permissions.replaceChildren("A text, which cannot ask for anything");
    const boxes = PERMISSIONS.map((permission) => {
      const box = element("input", { type: "checkbox", checked: isGranted(disk.grants, path, permission) });
      box.addEventListener("change", () => disk.allow(path, permission, box.checked));
      return element("label", {}, box, permission);
    });
    this.permissions.replaceChildren("Its code may use:", ...boxes);
  }
}
