// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Stops a program at a chosen call, as it stops when it runs out of stack, but at every place where that can happen.
import binaryen from "binaryen";

const CALLS_LEFT = "calls_left";

/** `binary` with a count of the calls its functions still take. The one that finds none left stops the program. */
export function withStoppingCalls(binary: Uint8Array): Uint8Array {
  const module = binaryen.readBinary(binary);
  module.setFeatures(binaryen.Features.All);
  const { i32 } = binaryen;
  module.addGlobal(CALLS_LEFT, i32, true, module.i32.const(-1));
  module.addGlobalExport(CALLS_LEFT, CALLS_LEFT);
  const left = () => module.global.get(CALLS_LEFT, i32);
  const setLeft = (value: number) => module.global.set(CALLS_LEFT, value);
  for (let index = 0; index < module.getNumFunctions(); index++) {
    const fn = module.getFunctionByIndex(index);
    const { module: importedFrom, body, results } = binaryen.getFunctionInfo(fn);
    if (importedFrom) continue;
    const count = module.if(
      module.i32.eqz(left()),
      module.block(null, [setLeft(module.i32.const(-1)), module.unreachable()]),
      setLeft(module.i32.sub(left(), module.i32.const(1))),
    );
    binaryen.Function.setBody(fn, module.block(null, [count, body], results));
  }
  return module.emitBinary();
}

/**
 * Runs `action` again and again, stopped at its first call, its second, and so on until it runs to its end. `check`
 * looks at the program after each stop.
 */
export function stopAtEachCall(
  exports: WebAssembly.Exports,
  action: (round: number) => unknown,
  check: (round: number) => void,
): number {
  const left = exports[CALLS_LEFT] as WebAssembly.Global;
  for (let round = 0; ; round++) {
    left.value = round;
    let isStopped = false;
    try {
      action(round);
    } catch {
      isStopped = true;
    }
    left.value = -1;
    if (!isStopped) return round;
    check(round);
  }
}
