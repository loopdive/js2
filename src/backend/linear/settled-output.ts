// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10232) A program that only prints is done when its top-level code has run: all the host can do then is read the text.
// The export that finishes the text and answers its length does the same each time, so the compiler calls it once. If
// that is final, the module needs no code that joins texts, and none that makes room for that.
//
// Only this export is asked. A function of the program that takes nothing and changes nothing could be answered, too, but
// its work belongs where it is called: a benchmark would measure nothing.

import { PREPARE_OUTPUT } from "../../shared/contracts/native-output.js";
import { readsThrownValue } from "../../shared/contracts/thrown-value-abi.js";
import { constant } from "../../wasm/model/constants.js";
import { I32 } from "../../wasm/model/instruction-builders.js";
import type { PackedStorage } from "../../wasm/physical/packed-code.js";
import { LiveCode } from "../../wasm/physical/started-module.js";
import { physicalFunctionIndex } from "../../wasm/physical/validate-module.js";

/** What the memory and the globals hold. */
export interface MachineState {
  readonly memory: ArrayBuffer;
  /** The value of a global that can change. */
  global(index: number): number | bigint;
}

/** The function that finishes the text, unless the host can call something else that changes what it finds. */
export function finishesOutput(module: PackedStorage): number | undefined {
  // Where nothing throws, nothing calls the readers of what was thrown.
  const entries = module.exports.filter(({ name }) => !readsThrownValue(name));
  const prepare = entries.find(({ name }) => name === PREPARE_OUTPUT);
  if (prepare?.desc.kind !== "func") return undefined;
  let writes = false;
  const others = new LiveCode(module, {
    instruction: (row) => (writes ||= WRITES_MEMORY.test(module.code.name(row))),
  });
  for (const { desc } of entries) {
    if (desc.kind === "func") {
      if (desc.index !== prepare.desc.index) others.reach(desc.index);
    } else if (desc.kind !== "global" || module.globals[desc.index]!.mutable) return undefined;
  }
  while (others.next());
  return writes || others.written.size || others.throws ? undefined : physicalFunctionIndex(module, prepare.desc.index);
}
const WRITES_MEMORY = /store|^memory\.(?!size)|atomic/;

/**
 * The state when the text is finished, and the length that `finish` answers from then on. Nothing if a second call
 * changes the state again. `variables` are the globals that can change.
 */
export function finishedOutput(
  finish: () => number,
  variables: readonly number[],
  state: MachineState,
): (MachineState & { readonly length: number }) | undefined {
  try {
    finish();
    const finished = copyOf(state, variables);
    const length = finish();
    return isSame(finished, state, variables) ? { ...finished, length } : undefined;
  } catch {
    // It traps or takes too long.
    return undefined;
  }
}

function copyOf({ memory, global }: MachineState, variables: readonly number[]): MachineState {
  const values = new Map(variables.map((index) => [index, global(index)]));
  return { memory: memory.slice(0), global: (index) => values.get(index)! };
}
function isSame(left: MachineState, right: MachineState, variables: readonly number[]): boolean {
  if (left.memory.byteLength !== right.memory.byteLength) return false;
  if (!variables.every((index) => Object.is(left.global(index), right.global(index)))) return false;
  const words = new BigInt64Array(right.memory);
  return new BigInt64Array(left.memory).every((word, index) => word === words[index]);
}

/** `module` in which the function at `finish` only pushes the length. */
export function withFinalLength<M extends PackedStorage>(module: M, finish: number, length: number): M {
  const list = module.code.pack([constant({ type: I32, value: length })]);
  const functions = module.functions.map((fn, index) => (index === finish ? { ...fn, locals: [], list } : fn));
  return { ...module, functions };
}
