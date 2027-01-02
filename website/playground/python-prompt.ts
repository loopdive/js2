// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10146) The Python tab: type a command, see what it answers, and use what it made in the next one. */
import "./python-prompt.css";
import { CommandLine } from "./python-command-line.js";
import type { Answer } from "../../packages/frontend-python/src/interactive/session.js";
import type { Command, OpenFiles } from "./python-prompt-worker.js";
import PromptWorker from "./python-prompt-worker.js?worker";
import { Transcript } from "./python-transcript.js";

const WELCOME = "Python in js2. Enter runs a command. An import finds the Python files in the editor.";

function button(text: string, onClick: () => void): HTMLButtonElement {
  const element = Object.assign(document.createElement("button"), { type: "button", textContent: text });
  element.addEventListener("click", onClick);
  return element;
}

export class PythonPrompt {
  readonly element = document.createElement("div");
  private readonly transcript = new Transcript();
  private readonly commandLine = new CommandLine((command) => this.run(command));
  private readonly status = document.createElement("span");
  private readonly stopButton = button("Stop", () => this.stop());
  private worker: Worker | undefined;
  /** What the command that runs may go on with. */
  private permit: string | undefined;
  private isLoading = false;
  private isStopping = false;

  constructor(private readonly openFiles: () => OpenFiles) {
    const { element, transcript, commandLine, status, stopButton } = this;
    element.className = "python-prompt";
    status.setAttribute("role", "status");
    const row = document.createElement("div");
    row.className = "python-command";
    row.append(
      commandLine.element,
      button("Run", () => commandLine.run()),
    );
    const bar = document.createElement("div");
    bar.className = "python-bar";
    bar.append(
      stopButton,
      button("Start over", () => this.startOver()),
      status,
    );
    element.append(transcript.element, row, bar);
    element.addEventListener("keydown", (event) => {
      // With something selected it copies.
      if (event.key !== "c" || !event.ctrlKey || !this.permit || commandLine.hasSelection) return;
      if (!getSelection()?.isCollapsed) return;
      event.preventDefault();
      this.stop();
    });
    this.showState();
  }

  /** Starts the first session, which loads the compiler. */
  load(): void {
    if (!this.transcript.element.hasChildNodes()) this.startOver();
  }

  private startOver(): void {
    this.transcript.clear();
    this.transcript.addLine(WELCOME, "note");
    this.start();
  }

  private start(): void {
    this.end();
    const worker = (this.worker = new PromptWorker());
    this.isLoading = true;
    this.showState();
    worker.onmessage = ({ data }: MessageEvent<Answer>) => this.show(data);
    worker.onerror = ({ message }) => this.endWith(message || "Python did not load.");
  }

  private end(): void {
    this.worker?.terminate();
    this.worker = undefined;
    this.isLoading = false;
    this.finish();
  }

  private endWith(error?: string): void {
    this.end();
    if (error !== undefined) this.transcript.addLine(error, "error");
    this.transcript.addLine("The session has ended. The next command starts a new one.", "note");
  }

  /** Returns whether the command runs: one at a time does. */
  private run(text: string): boolean {
    if (this.permit) return false;
    if (!this.worker) this.start();
    this.permit = URL.createObjectURL(new Blob());
    this.transcript.addLine(`>>> ${text.trimEnd().replaceAll("\n", "\n... ")}`, "typed");
    this.worker!.postMessage({ ...this.openFiles(), text, permit: this.permit } satisfies Command);
    this.showState();
    return true;
  }

  private stop(): void {
    URL.revokeObjectURL(this.permit!);
    this.isStopping = true;
    this.showState();
    // The button that had the focus is disabled now.
    this.commandLine.element.focus();
  }

  private show({ text, outcome }: Answer): void {
    this.isLoading = false;
    if (text !== undefined) this.transcript.print(text);
    if (outcome?.exitCode !== undefined) return this.endWith(outcome.error);
    if (!outcome) return this.showState();
    this.transcript.catchUp();
    if (outcome.error !== undefined) this.transcript.addLine(outcome.error, "error");
    this.finish();
  }

  /** No command runs any more. */
  private finish(): void {
    if (this.permit) URL.revokeObjectURL(this.permit);
    this.permit = undefined;
    this.isStopping = false;
    this.showState();
  }

  private showState(): void {
    const { isStopping, isLoading, permit, status, stopButton } = this;
    status.textContent = isStopping ? "Stopping …" : isLoading ? "Loading Python …" : permit ? "Running …" : "";
    stopButton.disabled = !permit || isStopping;
  }
}
