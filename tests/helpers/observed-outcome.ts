// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ObservedExports } from "../../src/native/observed-program.js";
import {
  irThrownText,
  type NativeExceptionExports,
  type NativeStdoutExports,
  printedText,
} from "../../src/shared/contracts/native-output.js";
import { compile } from "../../src/test262/test262-prepared-entry.js";
import { runnerOptions } from "./prepared-node-agreement.js";

/** What a host sees of a module: how each step ended, and what was printed. */
export function outcome(exports: ObservedExports): string[] {
  const ended = (name: string): string => {
    try {
      (exports[name] as (() => void) | undefined)?.();
      return "done";
    } catch (error) {
      const tag = exports.__exn_tag as WebAssembly.Tag | undefined;
      // V8 and a native program have different names for a stack that is full.
      if (!(error instanceof WebAssembly.Exception)) return "stopped";
      if (!tag) return "threw what the module cannot tell";
      return `threw ${irThrownText(exports as unknown as NativeExceptionExports, error.getArg(tag, 0))}`;
    }
  };
  const start = ended("__module_init");
  if (start !== "done") return [start];
  return [start, ended("__drain_microtasks"), printedText(exports as unknown as NativeStdoutExports)];
}

/** The module of a test for linear memory, and what it does in V8. */
export async function observable(source: string): Promise<{ binary: Uint8Array; exports: ObservedExports }> {
  const { binary, errors } = await compile(source, {
    ...runnerOptions(),
    scriptGoal: !source.includes("export {"),
    exceptionKindExport: true,
    target: "linear",
    backend: "linear",
  });
  if (errors.length) throw new Error(errors.map(({ message }) => message).join("; "));
  return { binary, exports: new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource)).exports };
}
