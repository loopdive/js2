// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { calledIntrinsic } from "../core/node-questions.js";
import type { IrFunction, IrInstr } from "../core/nodes.js";
import {
  IR_STRING_COMPARE_FN,
  JSSTR_CHARCODEAT_FN,
  NATIVE_CHARCODEAT_FN,
  FUNCTION_PROTOTYPE_CALL_HELPER,
} from "../core/runtime-symbols.js";
import { IR_ASYNC_CONSOLE_LOG_STRING_FN, IR_ASYNC_STRING_CONCAT_5_FN } from "../core/async-callables.js";
import { parseIrStringConcatManyArity } from "../core/string-runtime.js";
import { irGeneratorNumberBoxDemand } from "../runtime/generator-support.js";
import { hasLoneSurrogate } from "../../shared/contracts/string-surrogate.js";
import { readBodies, type BodyReader } from "./body-readers.js";

/** Each demand is one reader; `irProgramRuntimeDemands` asks all of them in one walk (#8748). */
type DemandReader<T> = () => BodyReader<T>;

const anyInstruction =
  (matches: (instruction: IrInstr) => boolean): DemandReader<boolean> =>
  () => {
    let found = false;
    return { read: (instruction) => void (found ||= matches(instruction)), result: () => found };
  };

/** One demand alone, over any set of functions. */
const demandOf =
  <T>(create: DemandReader<T>) =>
  (fns: readonly IrFunction[]): T =>
    readBodies(fns, { demand: create() }).demand;

const stringCompare = anyInstruction((instruction) => calledIntrinsic(instruction) === IR_STRING_COMPARE_FN);
const stdoutAppend = anyInstruction((instruction) => calledIntrinsic(instruction) === IR_ASYNC_CONSOLE_LOG_STRING_FN);
const stringEq = anyInstruction((instruction) => instruction.kind === "string.eq");
const stringLen = anyInstruction((instruction) => instruction.kind === "string.len");
const functionPrototypeCall = anyInstruction(
  (instruction) =>
    instruction.kind === "call" &&
    instruction.target.binding.kind === "runtime" &&
    instruction.target.binding.symbol === FUNCTION_PROTOTYPE_CALL_HELPER,
);
const stringCharCodeAt = anyInstruction((instruction) => {
  const symbol = calledIntrinsic(instruction);
  return (
    instruction.kind === "string.char_code_at" || symbol === JSSTR_CHARCODEAT_FN || symbol === NATIVE_CHARCODEAT_FN
  );
});

const stringConcat: DemandReader<{ readonly immutable: boolean; readonly owned: boolean }> = () => {
  let immutable = false;
  let owned = false;
  return {
    read(instruction) {
      if (instruction.kind !== "string.concat") return;
      if ((instruction.concatMode ?? "immutable") === "owned-append") owned = true;
      else immutable = true;
    },
    result: () => ({ immutable, owned }),
  };
};

const hostCallbackWrap: DemandReader<{ readonly host: boolean; readonly nativeDispatch: boolean }> = () => {
  let host = false;
  let nativeDispatch = false;
  return {
    read(instruction) {
      if (instruction.kind !== "closure.new") return;
      if (instruction.hostOneShot === true) host = true;
      if (instruction.domCallbackAuthority !== undefined) nativeDispatch = true;
    },
    result: () => ({ host, nativeDispatch }),
  };
};

const stringConst: DemandReader<{ readonly literal: boolean; readonly utf16: boolean }> = () => {
  let literal = false;
  let utf16 = false;
  const note = (value: string): void => {
    literal = true;
    utf16 ||= hasLoneSurrogate(value);
  };
  return {
    read(instruction) {
      if (instruction.kind === "string.const") note(instruction.value);
      if (instruction.kind === "extern.regex") {
        note(instruction.pattern);
        note(instruction.flags);
      }
    },
    result: () => ({ literal, utf16 }),
  };
};

const stringConcatMany: DemandReader<{ readonly arities: readonly number[] }> = () => {
  const arities = new Set<number>();
  return {
    read(instruction) {
      const symbol = calledIntrinsic(instruction);
      if (symbol === undefined) return;
      const arity = symbol === IR_ASYNC_STRING_CONCAT_5_FN ? 5 : parseIrStringConcatManyArity(symbol);
      if (arity !== null) arities.add(arity);
    },
    result: () => ({ arities: Object.freeze([...arities].sort((left, right) => left - right)) }),
  };
};

/**
 * (#3526 F2-S6) The sorted unique arities any of `fns` concatenates in one
 * batched call.
 *
 * Scanned AFTER the fusion pass, off the BATCHED IR, which is what makes it
 * different from its four siblings: there is no instruction kind to look for,
 * only the `call` targets the pass minted. Both producers are covered — the
 * `string.concat$arityN` family the pass emits, and the fixed
 * `async.string.concat$arity5` symbol async planning emits for the prepared
 * final main, which has its own arm with the identical lowering.
 *
 * A module with no fused root returns `[]` and freezes no family row.
 */
export const irStringConcatManyDemand = demandOf(stringConcatMany);

function runtimeDemands(functions: readonly IrFunction[]) {
  return {
    generatorNumberBoxDemand: irGeneratorNumberBoxDemand(functions),
    ...readBodies(functions, {
      stringCompareDemand: stringCompare(),
      stringEqDemand: stringEq(),
      stringLenDemand: stringLen(),
      stringConcatDemand: stringConcat(),
      stringCharCodeAtDemand: stringCharCodeAt(),
      stringConcatManyDemand: stringConcatMany(),
      stringConstDemand: stringConst(),
      hostCallbackWrapDemand: hostCallbackWrap(),
      functionPrototypeCallDemand: functionPrototypeCall(),
    }),
  };
}

// Folding and inlining leave many declarations with no instructions. Use
// the readers themselves to compute the empty answer once for all of them.
const emptyDemands = Object.freeze(runtimeDemands([]));
for (const field of Object.values(emptyDemands)) if (typeof field === "object") Object.freeze(field);

/** Every demand of one function, including instructions in its semantic async states. */
export function irProgramRuntimeDemands(fn: IrFunction) {
  if (!fn.asyncPlan && fn.blocks.every((block) => !block.instrs.length)) return emptyDemands;
  return runtimeDemands([fn]);
}

/** What the native string setup and (#7709) the stdout sink have to provide for `fns`. */
export function irNativeStringDemands(fns: readonly IrFunction[]) {
  return readBodies(fns, {
    constant: stringConst(),
    eq: stringEq(),
    len: stringLen(),
    concat: stringConcat(),
    concatMany: stringConcatMany(),
    stdoutAppend: stdoutAppend(),
  });
}
