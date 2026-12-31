// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Reuse the closed passes before linear lowering. Fixed records can hold
// both data and constants that specialize code. Observe which words the passes
// actually use, including copies by value. References carried through unchanged
// can be rebound in the private copy returned by the store.
import { closedPassInputs } from "../backend/wasmgc/program/internal-gc-carriers.js";
import { preparedValidationEnabled } from "../shared/contracts/prepared-validation.js";
import {
  ImageInputs,
  observingImage,
  restoreSegments,
  comparisonInputs,
  observeLiterals,
  rebindLiterals,
} from "../wasm/physical/literal-inputs.js";
import { walkInstructionDag } from "../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../wasm/model/neutral-instructions.js";
import { activePassStore, type LinearCommand, type SavedPasses } from "./command-pass-store.js";
import type { NeutralProgram } from "./library-bodies.js";

function question(program: NeutralProgram, compact: boolean, linear: boolean) {
  const slots = closedPassInputs(program);
  if (!slots || program.loopHelpers || program.elements.length || program.dataSegments.length) return;
  let size = 0;
  for (const fn of program.functions) {
    size += fn.body.length + 1;
    if (fn.code || fn.runsLoopPasses || size > 100_000) return;
  }
  for (const global of program.globals) {
    size += global.init.length + 1;
    if (size > 100_000) return;
  }

  const words: SavedPasses["words"] = [];
  const values: number[] = [];
  const globals = program.globals.map((global) => {
    if (global.mutable || global.init.at(-1)?.op !== "record.new") return global;
    const init = global.init.map((op) => {
      if (op.op !== "i32.const") return op;
      const word = { ...op, value: 0 };
      words.push(word);
      values.push(op.value);
      return word;
    });
    return { ...global, init };
  });
  if (!linear && !words.length) return;
  const fixed = words.length;
  const functions = comparisonInputs(program.functions, words, values, linear);
  if (!words.length || !activePassStore) return;
  const input = { ...program, globals, functions };
  // Preserve sharing of comparison operands. Each initializer word was copied separately.
  const store = activePassStore.store([input, slots, compact, floatingConstants(input), words.slice(fixed), linear]);
  return store && { input, words, values, store };
}

// Serialization may canonicalize NaNs. Retain
// the exact bits of every floating constant independently of that encoding.
function floatingConstants(input: NeutralProgram) {
  const values: bigint[] = [];
  const bits = new DataView(new ArrayBuffer(8));
  const seen = new Set<readonly NeutralInstr[]>();
  const collect = (op: NeutralInstr) => {
    if (op.op === "f64.const" || op.op === "f32.const") {
      bits.setFloat64(0, op.value);
      values.push(bits.getBigUint64(0));
    }
  };
  for (const fn of input.functions) walkInstructionDag(fn.body, collect, seen);
  for (const global of input.globals) walkInstructionDag(global.init, collect, seen);
  return values;
}

export function commandPasses(
  program: NeutralProgram,
  compact: boolean,
  run: (program: NeutralProgram) => NeutralProgram,
): NeutralProgram {
  if (!activePassStore || preparedValidationEnabled()) return run(program);
  const request = question(program, compact, false);
  if (!request) return run(program);
  const { input, words, values, store } = request;
  const saved = store.read();
  if (saved && "changes" in saved && rebindLiterals(saved, values)) return { ...program, ...saved.changes };
  const { result, required } = observeLiterals(words, values, () => run(input));
  const changes = replacements(input, result);
  if (!changes) return result;
  store.write({ changes, words, required });
  return result;
}

// Keep owner data from the new program (including external names), and
// every field replaced by the passes. Always take the three rewritten lists.
function replacements<T extends LinearCommand>(input: NeutralProgram, result: T) {
  const changes: Partial<T> = {};
  for (const key of Object.keys(result)) {
    if (Reflect.get(input, key) !== Reflect.get(result, key)) Reflect.set(changes, key, Reflect.get(result, key));
  }
  for (const key of Object.keys(input)) if (!Object.hasOwn(result, key)) return;
  return { ...changes, types: result.types, functions: result.functions, globals: result.globals };
}

// Observe both passes. A literal may travel by reference into the code
// or be stored directly in a fixed-width field. A read for any other
// purpose requires exactly the same value on the next build.
export function lowerCommand(
  program: NeutralProgram,
  compact: boolean,
  pass: (input: NeutralProgram) => NeutralProgram,
  lower: (input: NeutralProgram) => LinearCommand,
): LinearCommand {
  if (!activePassStore?.linear) return lower(commandPasses(program, compact, pass));
  const request = !preparedValidationEnabled() && question(program, compact, true);
  if (!request) return lower(pass(program));
  const { input, words, values, store } = request;
  const saved = store.read();
  if (saved && "linear" in saved && rebindLiterals(saved, values)) {
    const dataSegments = restoreSegments(saved.linear.dataSegments, values);
    return { ...program, ...saved.linear, dataSegments };
  }
  const image = new ImageInputs(words, values);
  const { result, required } = observeLiterals(words, values, () => {
    const passed = pass(input);
    return observingImage(image, () => lower(passed));
  });
  const dataSegments = image.save(result.dataSegments);
  if (dataSegments) {
    const changes = replacements(input, result);
    if (changes) store.write({ linear: { ...changes, dataSegments }, words, required });
  }
  return result;
}
