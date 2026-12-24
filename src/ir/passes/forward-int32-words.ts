// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  asValueId,
  directUses,
  forEachInstrDeep,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrUnary,
  type IrValueId,
} from "../core/nodes.js";
import { asVal, irVal } from "../core/types.js";
import { renameDirectOperands, renameTerminatorOperands } from "./inline-small.js";
import { WORD_OPERATORS } from "./narrow-bitwise-results.js";

const I32 = irVal({ kind: "i32" });

/**
 * A number that is an int32 (a widened i32, or the result of a signed bitwise operator) goes to a consumer that
 * truncates it to one as the i32 it is computed in, without a conversion to f64 and back.
 *
 * So does the quotient of one by a constant of at least 2, which i32.div_s computes: f64 rounds the quotient of two
 * int32 to the nearest of numbers far closer together than 1 / divisor, so it never reaches the next integer, and both
 * drop the fraction towards zero. A -0 becomes 0, as it does in every such consumer.
 *
 * Hygiene drops the f64 forms that have no consumer left. The builder cancels such a pair where it emits one
 * (`emitUnary`); this pass sees the definitions that inlining and folding bring together, and the operators.
 */
export function forwardInt32Words(fn: IrFunction): IrFunction {
  if (fn.asyncPlan) return fn;
  /** The definitions of the numbers that have a word. */
  const sources = new Map<IrValueId, IrInstrUnary | IrInstrBinary>();
  const divisors = new Map<IrValueId, number>();
  const words = new Map<IrValueId, IrValueId>();
  /** The definition of a number together with its word, which takes the place of the definition alone. */
  const definitions = new Map<IrInstr, readonly IrInstr[]>();
  const rename = new Map<IrValueId, IrValueId>();
  let { valueCount } = fn;
  const freshWord = () => ({ result: asValueId(valueCount++), resultType: I32 });

  const wordOf = (number: IrValueId): IrValueId | undefined => {
    const source = sources.get(number);
    if (source && !words.has(number)) words.set(number, defineWord(source));
    return words.get(number);
  };
  const defineWord = (source: IrInstrUnary | IrInstrBinary): IrValueId => {
    if (source.kind === "unary") return rename.get(source.rand) ?? source.rand;
    const divisor = divisorOf(source);
    const definition = divisor === undefined ? wordThenNumber(source) : numberThenQuotient(source, divisor);
    definitions.set(source, definition.instrs);
    return definition.word;
  };
  /** A bitwise operator answers its word, and the number is widened from it. */
  const wordThenNumber = (operation: IrInstrBinary) => {
    const word = freshWord();
    const { result, resultType, site } = operation;
    const widened: IrInstr = { kind: "unary", op: "f64.convert_i32_s", rand: word.result, result, resultType, site };
    return { word: word.result, instrs: [{ ...operation, ...word }, widened] };
  };
  const numberThenQuotient = (division: IrInstrBinary, divisor: number) => {
    const { site } = division;
    const by: IrInstr = { kind: "const", value: { kind: "i32", value: divisor }, ...freshWord(), site };
    const operands = { lhs: wordOf(division.lhs)!, rhs: by.result! };
    const quotient: IrInstr = { kind: "binary", op: "i32.div_s", ...operands, ...freshWord(), site };
    return { word: quotient.result!, instrs: [division, by, quotient] };
  };
  /** The divisor of a quotient that has a word. */
  const divisorOf = (instr: IrInstr): number | undefined => {
    if (instr.kind !== "binary" || instr.op !== "f64.div") return undefined;
    const dividend = sources.get(instr.lhs);
    return dividend && divisorOf(dividend) === undefined ? divisors.get(instr.rhs) : undefined;
  };
  const visit = (instr: IrInstr): void => {
    if (instr.result === null) return;
    if (instr.kind === "const") {
      if (instr.value.kind === "f64" && isDivisor(instr.value.value)) divisors.set(instr.result, instr.value.value);
    } else if (instr.kind === "unary") {
      if (instr.op === "f64.convert_i32_s") sources.set(instr.result, instr);
      const word = instr.op === "i32.trunc_sat_f64_s" ? wordOf(instr.rand) : undefined;
      if (word !== undefined) rename.set(instr.result, word);
    } else if (instr.kind === "binary") {
      if (WORD_OPERATORS.has(instr.op)) directUses(instr).forEach(wordOf);
      const isInt32 =
        WORD_OPERATORS.has(instr.op) && instr.op !== "js.shr_u" && asVal(instr.resultType!)?.kind === "f64";
      if (isInt32 || divisorOf(instr) !== undefined) sources.set(instr.result, instr);
    }
  };
  for (const block of fn.blocks) for (const root of block.instrs) forEachInstrDeep(root, visit);
  if (!words.size) return fn;

  const takeWords = (instr: IrInstr): IrInstr =>
    instr.kind === "binary" && WORD_OPERATORS.has(instr.op) ? renameDirectOperands(instr, words) : instr;
  const apply = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    buffer
      .flatMap((instr) => definitions.get(instr) ?? [instr])
      .map((instr) => renameDirectOperands(mapNestedBuffers(takeWords(instr), apply), rename));
  return {
    ...fn,
    valueCount,
    blocks: fn.blocks.map((block) => ({
      ...block,
      instrs: apply(block.instrs),
      terminator: renameTerminatorOperands(block.terminator, rename),
    })),
  };
}

const isDivisor = (value: number): boolean => Number.isInteger(value) && value >= 2 && value < 2 ** 31;
