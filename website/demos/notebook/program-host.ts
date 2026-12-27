// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Runs a compiled notebook. It needs nothing of the compiler, so an app can hold it with a finished module. */
import { printConsoleOutput } from "../../../src/runtime/console-output.js";
import { embedderHostImport } from "../../../src/runtime/embedder-hosts.js";
import { readThrownValue } from "../../../src/runtime/thrown-value.js";
import { kernelImports, waitingCall, webgpuKernelHost } from "../../../src/runtime/webgpu-kernels.js";
import type { GPUDevice } from "../../../src/runtime/webgpu-types.js";
import { EMBEDDER_WAKE } from "../../../src/shared/contracts/host-time.js";
import { EMBEDDER_PAGE } from "../../../src/shared/contracts/page-abi.js";
import { THROWN_VALUE_EXPORTS } from "../../../src/shared/contracts/thrown-value-abi.js";
import { pageBreaks } from "./page-breaks.js";

type Exports = Record<string, Function>;

export interface ProgramHost {
  /** The element that is the program's `document.body`. */
  readonly page: Element;
  /** For a module that was compiled for a graphics processor. */
  readonly device: GPUDevice | undefined;
  /** Ends the program at the next place where it waits. */
  readonly signal: AbortSignal;
  readonly print: (line: string) => void;
}

/** Runs the program to its end, and answers what stops its timers. */
export async function runProgram(module: BufferSource, host: ProgramHost): Promise<() => void> {
  const { page, device, signal, print } = host;
  const exportsNow = (): Exports => instance.exports as Exports;
  const service = (type: "page_exchange" | "wake_after") =>
    embedderHostImport({ type }, { domRoot: page }, exportsNow, thrownError)!;
  const wakeAfter = service("wake_after");
  const imports: WebAssembly.Imports = {
    env: {
      [EMBEDDER_PAGE.name]: service("page_exchange"),
      [EMBEDDER_WAKE.name]: wakeAfter,
    },
  };
  if (device) {
    const kernels = webgpuKernelHost(device, () => instance.exports.memory as WebAssembly.Memory);
    const read: typeof kernels.read = async (...places) => {
      printConsoleOutput(exportsNow());
      const answer = await kernels.read(...places);
      signal.throwIfAborted();
      return answer;
    };
    Object.assign(imports, kernelImports({ ...kernels, read }));
  }
  // A program that waits for the graphics processor makes breaks enough.
  const breaks = device ? undefined : pageBreaks(imports, signal, () => printConsoleOutput(exportsNow()));
  const { instance }: WebAssembly.WebAssemblyInstantiatedSource = await WebAssembly.instantiate(module, imports);
  const start = exportsNow().__module_init as () => unknown;
  const show = (text: string): void => text.split("\n").forEach(print);
  printConsoleOutput(exportsNow(), { print: show });
  const stop = (): void => void wakeAfter(Infinity);
  try {
    await (device || breaks ? waitingCall(start) : start)();
  } catch (error) {
    stop();
    throw thrownError(error, exportsNow());
  } finally {
    breaks?.end();
    printConsoleOutput(exportsNow());
  }
  return stop;
}

/** What JavaScript sees of an exception that left the program. */
function thrownError(error: unknown, exports: Exports): unknown {
  const tag = exports[THROWN_VALUE_EXPORTS.tag] as unknown as WebAssembly.Tag | undefined;
  if (!(error instanceof WebAssembly.Exception) || !tag || !error.is(tag)) return error;
  return readThrownValue(error.getArg(tag, 0), exports) ?? error;
}
