// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython's _stat functions and constants, using the guest's sys/stat.h. */
import { STAT_DATA } from "../../../../stdlib/generated/python-stat.js";
import { standaloneKernel } from "./standalone-kernel.js";
import type { Node } from "../../syntax.js";
import type { Evaluator } from "../evaluator.js";
import { raise } from "../errors.js";
import { numericIndex } from "../indices.js";
import { bool, Cells, int, ModuleObject, str, type Value } from "../values.js";

const kernel = standaloneKernel<{
  memory: WebAssembly.Memory;
  init(): number;
  key(i: number): number;
  value(i: number): number;
  method(i: number): number;
  doc(i: number): number;
  invoke(i: number, mode: number): number;
}>(STAT_DATA);

function modeOf(run: Evaluator, arg: Value, at: Node) {
  // PyLong_AsUnsignedLong reads an int subclass directly, bypassing __index__.
  const value = arg.kind === "instance" && arg.scalarValue?.kind === "int" ? arg.scalarValue : arg;
  const n = numericIndex(run, value, at, undefined, "a file mode");
  if (n < 0) return raise("OverflowError", "can't convert negative value to unsigned int", at);
  if (n > 0xffff_ffff) return raise("OverflowError", "Python int too large to convert to C unsigned long", at);
  return n;
}

export function statModule(run: Evaluator): ModuleObject {
  const wasm = kernel();
  const data = new Uint8Array(wasm.memory.buffer);
  const decoder = new TextDecoder();
  const text = (p: number) => decoder.decode(data.subarray(p, data.indexOf(0, p)));
  const cells = new Cells([
    ["__name__", str("_stat")],
    ["__doc__", str(text(wasm.doc(-1)))],
  ]);
  const module = new ModuleObject("_stat", cells, "library");
  const count = wasm.init();
  for (let i = 0; i < count; i++) cells.set(text(wasm.key(i)), int(wasm.value(i)));
  for (let i = 0; wasm.method(i); i++) {
    const name = text(wasm.method(i));
    cells.set(name, {
      kind: "builtin",
      name,
      self: module,
      doc: text(wasm.doc(i)),
      call: ({ values, keywords }, at) => {
        if (keywords.size) return raise("TypeError", "_stat." + name + "() takes no keyword arguments", at);
        if (values.length !== 1)
          return raise(
            "TypeError",
            "_stat." + name + "() takes exactly one argument (" + values.length + " given)",
            at,
          );
        const result = wasm.invoke(i, modeOf(run, values[0], at));
        if (name === "filemode") return str(text(result));
        return name.startsWith("S_IS") ? bool(result !== 0) : int(result);
      },
    });
  }
  return module;
}
