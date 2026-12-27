// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The notebook page: compiles the cells in a worker and runs the module here, where its page and its device are. */
import { element, kilobytes } from "../../public/shared/element.js";
import type { GPUDevice } from "../../../src/runtime/webgpu-types.js";
import type { CompileResult } from "../../../src/index.js";
import { webgpuDevice } from "../../../src/runtime/webgpu-kernels.js";
import { type CellView, cellView } from "./code-cell.js";
import type { CompileAnswer, CompileRequest } from "./compiler-worker.js";
import { type Cell, cellsOf, type NotebookProgram, outputByCell, programOf } from "./notebook.js";
import { runProgram } from "./program-host.js";
import chart from "./notebooks/spiral/chart.ts?raw";
import main from "./notebooks/spiral/main.py?raw";

const worker = new Worker(new URL("./compiler-worker.ts", import.meta.url), { type: "module" });

function compiled(request: CompileRequest): Promise<CompileAnswer> {
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<CompileAnswer>) => resolve(data);
    worker.onerror = ({ message }) => reject(new Error(message || "The compiler could not be loaded"));
    worker.postMessage(request);
  });
}

/** Undefined in a browser that cannot run programs on it. A device that got lost makes place for another one. */
let found: Promise<GPUDevice | undefined> | undefined;
function graphicsDevice(): Promise<GPUDevice | undefined> {
  if (!found) {
    const { gpu } = navigator as { readonly gpu?: Parameters<typeof webgpuDevice>[0] };
    found = webgpuDevice(gpu).catch(() => undefined);
    void found.then((device) => device?.lost.then(() => (found = undefined)));
  }
  return found;
}

const seconds = (milliseconds: number): string => `${(milliseconds / 1000).toFixed(1)} s`;

class NotebookPage {
  private readonly run = element("button", { className: "run", textContent: "Run all cells" });
  private readonly stop = element("button", { textContent: "Stop", hidden: true });
  private readonly status = element("p", { role: "status" });
  private readonly output = element("div");
  private readonly views: readonly CellView[];
  private running: { readonly end: AbortController; stopTimers?: () => void } | undefined;

  constructor(
    root: HTMLElement,
    private readonly cells: readonly Cell[],
  ) {
    this.views = cells.map(cellView);
    root.append(
      element("div", { className: "bar" }, this.run, this.stop, this.status),
      element("aside", { className: "live", ariaLabel: "What the TypeScript cell draws" }, this.output),
      element("div", { className: "cells" }, ...this.views.map(({ node }) => node)),
    );
    this.run.addEventListener("click", () => void this.start());
    this.stop.addEventListener("click", () => this.running?.end.abort());
  }

  async start(): Promise<void> {
    this.running?.stopTimers?.();
    const end = new AbortController();
    this.running = { end };
    this.run.disabled = true;
    this.status.classList.remove("failed");
    for (const view of this.views) view.clear();
    try {
      await this.compileAndRun(end.signal);
    } catch (error) {
      if (end.signal.aborted) this.say("Stopped.");
      else this.fail(error instanceof Error ? error.message : String(error));
    }
    this.run.disabled = false;
    this.stop.hidden = true;
  }

  private async compileAndRun(signal: AbortSignal): Promise<void> {
    this.say("Compiling Python and TypeScript …");
    const device = await graphicsDevice();
    const program = programOf(this.cells);
    const options = {
      deferTopLevelInit: true,
      emitWat: false,
      prefer: "quick-build",
      webgpu: device !== undefined,
    } as const;
    const answer = await compiled({ files: program.files, entry: program.entry, options });
    if ("failure" in answer) throw new Error(answer.failure);
    const { result, milliseconds } = answer;
    if (!result.success) return this.showErrors(result, program);
    const what = `One module of ${kilobytes(result.binary.length)}, compiled in ${seconds(milliseconds)}.`;
    const place = device ? "your graphics processor" : "the processor, as this browser offers no WebGPU here";
    this.say(`${what} Training on ${place} …`);
    this.stop.hidden = false;
    this.output.replaceChildren();
    const start = performance.now();
    const print = outputByCell((cell, line) => this.views[cell]!.print(line));
    const host = { page: this.output, device, signal, print };
    this.running!.stopTimers = await runProgram(result.binary as BufferSource, host);
    this.say(`${what} Trained in ${seconds(performance.now() - start)} on ${place}.`);
  }

  private showErrors({ errors }: CompileResult, program: NotebookProgram): void {
    for (const { file, line, message, severity } of errors) {
      if (severity !== "error") continue;
      const place = program.place(file, line);
      this.views[place.cell]?.fail(message, place.line);
    }
    this.fail("These cells do not compile: the message is below the cell.");
  }

  private fail(message: string): void {
    this.status.classList.add("failed");
    this.say(message);
  }

  private say(text: string): void {
    this.status.textContent = text;
  }
}

void new NotebookPage(document.getElementById("notebook")!, cellsOf(main, { "chart.ts": chart })).start();
