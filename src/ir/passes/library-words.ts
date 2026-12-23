// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  asValueId,
  forEachInstrDeep,
  mapNestedBuffers,
  type IrBinop,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrCall,
  type IrSiteId,
  type IrValueId,
} from "../core/nodes.js";
import { asVal, irVal, type IrType } from "../core/types.js";
import { WORD_OPERATORS } from "./narrow-bitwise-results.js";

const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });
const isNumber = (type: IrType): boolean => asVal(type)?.kind === "f64";

/** Which numbers of a function are int32 and passed as words, where its source sees f64. */
export interface WordSignature {
  readonly params: readonly boolean[];
  readonly result: boolean;
}

/** The word signature of a library function and of each function it calls, by name. */
export interface LibraryWords extends WordSignature {
  readonly callees: ReadonlyMap<string, WordSignature>;
}

/** The operators that compute the word of their f64 result from the words of its operands, all within int32 range. */
const WORD_ARITHMETIC: Partial<Record<IrBinop, IrBinop>> = {
  "f64.add": "i32.add",
  "f64.sub": "i32.sub",
  "f64.mul": "i32.mul",
};

/**
 * What a library function (`src/stdlib/`) promises about its int32 numbers, which no program does: those `words` names
 * are, so they are passed as words, and so is every operand of a bitwise operator, so it becomes a word without
 * ToInt32: by i32 arithmetic where it is a sum, a difference or a product of such numbers, else by one truncation.
 * `forwardInt32Words` then drops the conversions that meet.
 */
export function libraryWords(fn: IrFunction, words: LibraryWords): IrFunction {
  const definitionOf = new Map<IrValueId, IrInstr>();
  const numbers = new Set(fn.params.filter(({ type }) => isNumber(type)).map(({ value }) => value));
  const collect = (instr: IrInstr): void => {
    if (instr.result === null) return;
    if (isNumber(instr.resultType!)) numbers.add(instr.result);
    definitionOf.set(instr.result, instr);
  };
  for (const block of fn.blocks) for (const root of block.instrs) forEachInstrDeep(root, collect);

  let { valueCount } = fn;
  const fresh = (): IrValueId => asValueId(valueCount++);
  /** The words this pass has widened a number from. */
  const wordOf = new Map<IrValueId, IrValueId>();
  const constantOf = (number: IrValueId): number | undefined => {
    const definition = definitionOf.get(number);
    if (definition?.kind !== "const") return undefined;
    return definition.value.kind === "f64" || definition.value.kind === "i32" ? definition.value.value : undefined;
  };
  /** Whether `number` is an integer whose word needs no truncation. */
  const isInteger = (number: IrValueId): boolean => {
    if (wordOf.has(number) || Number.isInteger(constantOf(number))) return true;
    const definition = definitionOf.get(number);
    return definition?.kind === "unary" ? definition.op === "f64.convert_i32_s" : isWordArithmetic(definition);
  };
  const isWordArithmetic = (instr: IrInstr | undefined): instr is IrInstrBinary =>
    instr?.kind === "binary" && instr.op in WORD_ARITHMETIC && isInteger(instr.lhs) && isInteger(instr.rhs);
  /** The instructions that define `result`, the word of `number`. */
  const define = (number: IrValueId, result: IrValueId, site?: IrSiteId): IrInstr[] => {
    const word = { result, resultType: I32, site };
    const value = constantOf(number);
    if (value !== undefined) return [{ kind: "const", value: { kind: "i32", value: Math.trunc(value) }, ...word }];
    const definition = definitionOf.get(number);
    if (!isWordArithmetic(definition)) return [{ kind: "unary", op: "i32.trunc_sat_f64_s", rand: number, ...word }];
    const { definitions, taken } = withWords([definition.lhs, definition.rhs], () => true, site);
    const [lhs, rhs] = taken as [IrValueId, IrValueId];
    return [...definitions, { kind: "binary", op: WORD_ARITHMETIC[definition.op]!, lhs, rhs, ...word }];
  };
  const widening = (rand: IrValueId, result: IrValueId, site?: IrSiteId): IrInstr => {
    wordOf.set(result, rand);
    return { kind: "unary", op: "f64.convert_i32_s", rand, result, resultType: F64, site };
  };
  /** `operands` with a word for each number that `takes` it as one, and the instructions that define those words. */
  const withWords = (operands: readonly IrValueId[], takes: (index: number) => boolean, site?: IrSiteId) => {
    const definitions: IrInstr[] = [];
    const taken = operands.map((operand, index) => {
      if (!takes(index) || !numbers.has(operand)) return operand;
      const known = wordOf.get(operand);
      if (known !== undefined) return known;
      const word = fresh();
      definitions.push(...define(operand, word, site));
      return word;
    });
    return { definitions, taken };
  };
  const callOverWords = (call: IrInstrCall, { params, result }: WordSignature): IrInstr[] => {
    const { definitions, taken: args } = withWords(call.args, (index) => params[index]!, call.site);
    if (!result) return [...definitions, { ...call, args }];
    const word = fresh();
    return [...definitions, { ...call, args, result: word, resultType: I32 }, widening(word, call.result!, call.site)];
  };
  const operatorOverWords = (operation: IrInstrBinary): IrInstr[] => {
    const { lhs, rhs, result, resultType, site } = operation;
    if (operation.op === "js.bitor" && constantOf(rhs) === 0 && numbers.has(lhs)) {
      if (!isNumber(resultType!)) return define(lhs, result!, site);
      const word = fresh();
      return [...define(lhs, word, site), widening(word, result!, site)];
    }
    const { definitions, taken } = withWords([lhs, rhs], () => true, site);
    return [...definitions, { ...operation, lhs: taken[0]!, rhs: taken[1]! }];
  };
  const convert = (instr: IrInstr): IrInstr[] => {
    const callee = instr.kind === "call" ? words.callees.get(instr.target.name) : undefined;
    if (instr.kind === "call" && callee) return callOverWords(instr, callee);
    if (instr.kind === "binary" && WORD_OPERATORS.has(instr.op)) return operatorOverWords(instr);
    if (instr.kind === "early.return" && instr.value !== null) {
      const { definitions, taken } = withWords([instr.value], () => words.result, instr.site);
      return [...definitions, { ...instr, value: taken[0]! }];
    }
    return [mapNestedBuffers(instr, rewrite)];
  };
  const rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] => buffer.flatMap(convert);

  const entry: IrInstr[] = [];
  const params = fn.params.map((param, index) => {
    if (!words.params[index]) return param;
    const value = fresh();
    entry.push(widening(value, param.value));
    return { ...param, value, type: I32 };
  });
  const blocks = fn.blocks.map((block, index) => {
    const instrs = [...(index === 0 ? entry : []), ...rewrite(block.instrs)];
    if (block.terminator.kind !== "return") return { ...block, instrs };
    const { definitions, taken } = withWords(block.terminator.values, () => words.result, block.terminator.site);
    return { ...block, instrs: [...instrs, ...definitions], terminator: { ...block.terminator, values: taken } };
  });
  return { ...fn, params, resultTypes: words.result ? [I32] : fn.resultTypes, blocks, valueCount };
}
