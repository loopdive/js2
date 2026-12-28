// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Runs a compiled Python program as its host. A page can load it without the compiler. */
import { EMBEDDER_RANDOM } from "../shared/contracts/host-random.js";
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK } from "../shared/contracts/host-time.js";
import { printedText, reportedText } from "../shared/contracts/native-output.js";
import type { WebgpuKernelHost } from "../shared/contracts/webgpu-kernels-abi.js";
import { createRandomHost } from "./random-host.js";
import { kernelImports, waitingCall, webgpuKernelHost } from "./webgpu-kernels.js";
import type { GPUDevice } from "./webgpu-types.js";

export interface PythonRun {
  readonly exports: Readonly<Record<string, (...args: number[]) => number>>;
  readonly output: string;
  /** What ended the program, as the last line of Python's own report: `ValueError: the text`. */
  readonly error: string | undefined;
  /** What a program in CPython's interpreter wrote to `sys.stderr`, with Python's whole report of `error`. */
  readonly errorOutput?: string;
}

/** What a call from the host printed, and the error that ended it. */
export type PythonOutcome = Omit<PythonRun, "exports" | "errorOutput">;

/** What Python and libraries in Rust write before they end the program. */
const FATAL = /^(Fatal Python error: .*|thread .* panicked at .*\n.*)/m;

let randomBits: (() => number) | undefined;

const SERVICES = {
  [EMBEDDER_CLOCK.name]: Date.now,
  [EMBEDDER_MONOTONIC_CLOCK.name]: () => performance.now(),
  [EMBEDDER_RANDOM.name]: () => (randomBits ??= createRandomHost())(),
};

/** Host services for instantiating the same compiled Python module repeatedly. */
export const PYTHON_IMPORTS = { [EMBEDDER_RANDOM.module]: SERVICES };

/** With a `device` the program can use kernels for the graphics processor, for whose results it waits. */
export async function runPython(module: Uint8Array, device?: GPUDevice): Promise<PythonRun> {
  const host: WebgpuKernelHost | undefined =
    device && webgpuKernelHost(device, (): WebAssembly.Memory => instance.exports.memory as WebAssembly.Memory);
  const { instance }: WebAssembly.WebAssemblyInstantiatedSource = await WebAssembly.instantiate(
    module as BufferSource,
    { ...PYTHON_IMPORTS, ...(host && kernelImports(host)) },
  );
  return runPythonInstance(instance, host);
}

/** Start an instance after its host has supplied any inputs in memory. */
export async function runPythonInstance(instance: WebAssembly.Instance, host?: WebgpuKernelHost): Promise<PythonRun> {
  const exports = instance.exports as PythonRun["exports"];
  const start = exports.__module_init!;
  try {
    await (host ? waitingCall(start) : start)();
  } catch (thrown) {
    const written = errorOutput(exports);
    const [fatal] = written.errorOutput?.match(FATAL) ?? [];
    if (fatal) return { exports, output: printedText(exports), error: fatal, ...written };
    return { exports, ...raisedOutcome(thrown, printedText(exports)), ...written };
  }
  return { exports, output: printedText(exports), error: undefined, ...errorOutput(exports) };
}

function errorOutput(exports: PythonRun["exports"]): Pick<PythonRun, "errorOutput"> {
  const { __stderr_prepare: prepare } = exports;
  return prepare ? { errorOutput: printedText({ ...exports, __stdout_prepare: prepare }) } : {};
}

export function outcomeOf(exports: PythonRun["exports"], call: () => unknown): PythonOutcome {
  const before = printedText(exports).length;
  const printed = (): string => printedText(exports).slice(before);
  try {
    call();
  } catch (thrown) {
    return raisedOutcome(thrown, printed());
  }
  return { output: printed(), error: undefined };
}

/** `text`: what was printed, which ends with the program's report of its exception. */
function raisedOutcome(thrown: unknown, text: string): PythonOutcome {
  const report = reportedText(text);
  // A limit of the frontend ends the program with a trap behind its report.
  if (!report) throw thrown;
  return report;
}
