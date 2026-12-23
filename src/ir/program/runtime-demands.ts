// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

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

/** The symbol of an intrinsic-bound call. */
const calledIntrinsic = (instruction: IrInstr): string | undefined =>
  instruction.kind === "call" && instruction.target.binding.kind === "intrinsic"
    ? instruction.target.binding.symbol
    : undefined;

/** One demand alone, over any set of functions. */
const demandOf =
  <T>(create: DemandReader<T>) =>
  (fns: readonly IrFunction[]): T => {
    const reader = create();
    readBodies(fns, [reader]);
    return reader.result();
  };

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
 * (#3526 F2-S1) True when any of `fns` performs a string relational compare.
 *
 * The seam carries no `intrinsic` instruction — from-ast emits a plain `call`
 * through the `IR_STRING_COMPARE_FN` sentinel func-ref — so the demand is read
 * off the call population directly, the way `irGeneratorNumberBoxDemand` reads
 * the `gen.setReturn` one. The same predicate answers the freeze request and
 * the owner-local partition below, so the two can never disagree.
 */
export const irStringCompareDemand = demandOf(stringCompare);

/** (#7709) True when any of `fns` appends a line to the program's stdout (the native output sink). */
export const irStdoutAppendDemand = demandOf(stdoutAppend);

/**
 * (#3526 F2-S3) True when any of `fns` compares two strings for equality.
 *
 * Simpler than `irStringCompareDemand`: `string.eq` IS an instruction kind, so
 * the scan is a plain kind test rather than a walk of the `call` population.
 * The same predicate answers the freeze request and the owner-local partition
 * below, so the two can never disagree.
 */
export const irStringEqDemand = demandOf(stringEq);

/**
 * (#3526 F2-S4) True when any of `fns` reads a string's `.length`.
 *
 * A plain `string.len` instruction-kind test, the twin of `irStringEqDemand`.
 * The same predicate answers the freeze request and the owner-local partition
 * below, so the two can never disagree — and it is deliberately the same
 * enumeration `prepareStrings`'s `usesStringLen` scan performs, so the freeze
 * cannot request a row for a demand the attachment pass will not find.
 */
export const irStringLenDemand = demandOf(stringLen);

/**
 * (#3526 F2-S5) Which concat MODES any of `fns` performs.
 *
 * A `string.concat` instruction-kind scan like `irStringLenDemand`, but it
 * returns a PAIR: the seam has two feature rows and the producer maps
 * `concatMode` onto one of two callable symbols
 * (`src/legacy/ir-bridge/string-support.ts`'s `irStringCallableProviderRef`), so this mirrors
 * that mapping exactly — `instr.concatMode ?? "immutable"`. A module with no
 * builder loop then freezes no `owned-append` row at all.
 *
 * The same predicate answers the freeze request and the owner-local partition
 * below, so the two can never disagree.
 */
export const irStringConcatDemand = demandOf(stringConcat);

/**
 * (#3526 F3-S1) Which host callback MAKER arms any of `fns` crosses.
 *
 * Read off `closure.new`, which is the ONLY lane-free place both arms are
 * visible: `hostOneShot` is set exclusively by `lowerHostVoidCallbackExpression`
 * for a certified void callback that is NOT `standaloneDomReusable`, and
 * `domCallbackAuthority` exclusively for one that is. The maker `call` itself
 * cannot serve as the demand, because on the exact standalone-DOM lane there is
 * no call to find — the packed closure goes straight to the DOM import — and a
 * demand only the host arm can produce would leave the dispatcher lane with no
 * frozen row for the manifest to admit it by.
 *
 * The same predicate answers the freeze request and the owner-local partition
 * below, so the two can never disagree.
 */
export const irHostCallbackWrapDemand = demandOf(hostCallbackWrap);

/**
 * (#3526 F3-S3) Whether any of `fns` calls the `%Function.prototype%` helper.
 *
 * Exactly the enumeration the preregister scan below repeats, so a demand the
 * freeze requests can never be one the admission then refuses. The seam carries
 * no intrinsic instruction — from-ast emits a plain zero-arg `call` on the
 * runtime symbol — so this is read off `call`, the only place the use is
 * visible before the freeze.
 */
export const irFunctionPrototypeCallDemand = demandOf(functionPrototypeCall);

/**
 * (#3526 F2-S8) Which literal-storage namespaces any of `fns` needs.
 *
 * TWO producers, exactly the enumeration `prepareStrings`' own literal scan
 * performs: a `string.const` instruction, and an `extern.regex`, whose pattern
 * and flags lower through two `emitStringConst` calls and DO occupy
 * `string_constants` globals on the host lane. Counting the regex is what keeps
 * a regex-only module's frozen `hostCapabilityRecords` truthful about the
 * namespace it imports — even though its two literals still reach emission
 * through the no-storage fallback until that seam carries a `storage` of its
 * own (measured: 2 reaches, REGEX/gc-host, and 0 for `string.const` anywhere).
 *
 * `utf16` is the ONE derivation, `hasLoneSurrogate`, shared with the legacy
 * collector through `src/string-surrogate.ts`. It is a per-literal fact inside
 * the host arm, never an arm of its own — the pair says which feature ROWS the
 * module needs, not which authority answers them.
 */
export const irStringConstDemand = demandOf(stringConst);

/**
 * (#3526 F2-S7) True when any of `fns` performs a guarded `charCodeAt` read.
 *
 * TWO producers reach WasmGC codegen and BOTH are demand — this is the only
 * scan in the family that is not a single instruction kind:
 *
 *  * a `string.char_code_at` instruction, minted by `from-ast` only with
 *    receiver-encoding evidence; and
 *  * an `intrinsic` `call` whose symbol is the plan-path pair
 *    `__jsstr_charCodeAt` / `__str_charCodeAt` — the SAME enumeration the host
 *    pre-registration scan performs further down, minus the trusted symbol.
 *
 * The proof-licensed symbols (`__jsstr_charCodeAt_trusted`, and the
 * `__str_flatten` + `__str_flat_charCodeAt` preheader pair) are deliberately
 * NOT demand: they are a different, plan-time-decided feature this slice does
 * not govern, so a hoisted char-read loop freezes no row and its arms are
 * untouched.
 *
 * The same predicate answers the freeze request and the owner-local partition
 * below, so the two can never disagree.
 */
export const irStringCharCodeAtDemand = demandOf(stringCharCodeAt);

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

/** Every demand of one function. The generator one needs value types and walks generators only. */
export function irProgramRuntimeDemands(fn: IrFunction) {
  const readers = {
    stringCompareDemand: stringCompare(),
    stringEqDemand: stringEq(),
    stringLenDemand: stringLen(),
    stringConcatDemand: stringConcat(),
    stringCharCodeAtDemand: stringCharCodeAt(),
    stringConcatManyDemand: stringConcatMany(),
    stringConstDemand: stringConst(),
    hostCallbackWrapDemand: hostCallbackWrap(),
    functionPrototypeCallDemand: functionPrototypeCall(),
  };
  readBodies([fn], Object.values(readers));
  return {
    generatorNumberBoxDemand: irGeneratorNumberBoxDemand([fn]),
    stringCompareDemand: readers.stringCompareDemand.result(),
    stringEqDemand: readers.stringEqDemand.result(),
    stringLenDemand: readers.stringLenDemand.result(),
    stringConcatDemand: readers.stringConcatDemand.result(),
    stringCharCodeAtDemand: readers.stringCharCodeAtDemand.result(),
    stringConcatManyDemand: readers.stringConcatManyDemand.result(),
    stringConstDemand: readers.stringConstDemand.result(),
    hostCallbackWrapDemand: readers.hostCallbackWrapDemand.result(),
    functionPrototypeCallDemand: readers.functionPrototypeCallDemand.result(),
  };
}
