// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The parts of a function that has a version for guessed kinds of its parameters (#9569): see `guess-parameters.ts`. */
import { createDerivedIrUnitId } from "../../shared/contracts/identity-values.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import type { GuessedKind, ParameterGuesses } from "../analysis/parameter-guesses.js";
import type { IntrinsicId } from "../core/intrinsics.js";
import { forEachBodyInstruction, suspendsFunction } from "../core/node-questions.js";
import type { IrDerivedUnitProvenance, IrUnitId } from "../identity.js";
import { irUnitFuncRef } from "../callable-bindings.js";
import {
  asBlockId,
  collectTerminatorUses,
  collectUses,
  mapTerminatorUses,
  type IrBlock,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrInstrClosureCap,
  type IrParam,
  type IrType,
  type IrValueId,
} from "../nodes.js";
import { hasCountedStringAppend } from "../strings/counted-string-append-provenance.js";
import { copiedBlocks } from "./copy-function.js";
import { F64, intrinsicOf, NewValues } from "./new-values.js";
import { CARRIER } from "./number-parts.js";
import { rewriteBlocks } from "./rewriting.js";

/** The instructions of the greatest function worth a second version. */
const MAX_INSTRUCTIONS = 600;

/** The functions of a program, with the units that are versions of others. */
export interface VersionedFunctions {
  readonly functions: readonly IrFunction[];
  readonly derivedUnits: readonly IrDerivedUnitProvenance[];
}

export function canHaveVersions(fn: IrFunction): boolean {
  if (fn.asyncRuntime || fn.realmOfParameter !== undefined || suspendsFunction(fn)) return false;
  if (hasCountedStringAppend(fn)) return false;
  let size = 0;
  let isPlain = true;
  forEachBodyInstruction(fn, ({ kind }) => {
    size++;
    isPlain &&= kind !== "raw.wasm";
  });
  return isPlain && size <= MAX_INSTRUCTIONS;
}

/** The versions that a function can have. A guessed one can have one for whole numbers itself. */
const VERSIONS = ["guessed", "general", "whole"] as const;

export function versionProvenance(parentId: IrUnitId, version: (typeof VERSIONS)[number]): IrDerivedUnitProvenance {
  const identity = { parentId, role: "parameter-guess", ordinal: VERSIONS.indexOf(version) } as const;
  return Object.freeze({ id: createDerivedIrUnitId(identity), ...identity });
}

/** The type of a kind, what tells it, and what takes it out of a general value. */
const KINDS: Readonly<Record<GuessedKind, { type: IrType; test: IntrinsicId; unwrap: IntrinsicId }>> = {
  number: { type: F64, test: "js.value.is_number", unwrap: "js.number.unbox" },
  string: { type: { kind: "string" }, test: "js.value.is_string", unwrap: "js.value.as_string" },
};

export interface Version {
  /** The function as it was. */
  readonly fn: IrFunction;
  /** What of a closure its body reads. */
  readonly captures: readonly IrInstrClosureCap[];
  /** The function without its closure: it gets the captures as its first parameters. */
  readonly body: IrFunction;
  /** By the positions in `body`. */
  readonly guesses: ParameterGuesses;
  readonly guessed: IrDerivedUnitProvenance;
  readonly general: IrDerivedUnitProvenance;
}

export function versionOf(fn: IrFunction, guesses: ParameterGuesses): Version | undefined {
  const [guessed, general] = [versionProvenance(fn.unitId, "guessed"), versionProvenance(fn.unitId, "general")];
  if (!fn.closureSubtype) return { fn, captures: [], body: fn, guesses, guessed, general };
  const { closureSubtype: _, ...rest } = fn;
  const [entry, ...others] = fn.blocks;
  const [self, ...params] = fn.params;
  const captures = entry!.instrs.filter((instr) => instr.kind === "closure.cap");
  const blocks = [{ ...entry!, instrs: entry!.instrs.filter(({ kind }) => kind !== "closure.cap") }, ...others];
  if (blocks.some((block) => usesValue(block, self!.value))) return undefined;
  const captured = captures.map(
    ({ result, resultType, index }): IrParam => ({ value: result!, type: resultType!, name: `capture${index}` }),
  );
  return {
    fn,
    captures,
    body: { ...rest, params: [...captured, ...params], blocks },
    guesses: new Map([...guesses].map(([position, kind]) => [position - 1 + captures.length, kind])),
    guessed,
    general,
  };
}

const usesValue = (block: IrBlock, value: IrValueId): boolean =>
  collectTerminatorUses(block).includes(value) ||
  block.instrs.some((instr) => collectUses(instr, { deep: true }).includes(value));

const refTo = ({ fn }: Version, unitId: IrUnitId, suffix: string) =>
  irUnitFuncRef({ unitId, name: `${fn.name}$${suffix}` });

/** The version for the guessed kinds: it gets those parameters as what they are, and makes general values of them first. */
export function guessedBody({ body, guesses, guessed }: Version, registry?: AllocSiteRegistry): IrFunction {
  const [entry, ...others] = copiedBlocks(body, guessed.id, registry);
  const fresh = new NewValues(body.valueCount);
  const wrapped: IrInstr[] = [];
  const params = body.params.map((param, position): IrParam => {
    const kind = guesses.get(position);
    if (!kind) return param;
    const value = fresh.next();
    const { site } = entry!.instrs[0] ?? {};
    wrapped.push(
      kind === "number"
        ? intrinsicOf("js.number.box", value, param.value, { site })
        : { kind: "coerce.to_externref", value, result: param.value, resultType: CARRIER, site },
    );
    return { ...param, value, type: KINDS[kind].type };
  });
  return {
    ...body,
    unitId: guessed.id,
    name: `${body.name}$guessed`,
    params,
    exported: false,
    blocks: [{ ...entry!, instrs: [...wrapped, ...entry!.instrs] }, ...others],
    valueCount: fresh.valueCount,
  };
}

/** The version for all other values. */
export function generalBody({ body, general }: Version, registry?: AllocSiteRegistry): IrFunction {
  const blocks = copiedBlocks(body, general.id, registry);
  return { ...body, unitId: general.id, name: `${body.name}$general`, exported: false, blocks };
}

/** What stands for the function: it tests its arguments and calls one of the versions. */
export function entryOf(version: Version, isNumeric: boolean): IrFunction {
  const { slots: _, ...fn } = version.fn;
  const { captures, guesses, general } = version;
  const place = { site: fn.blocks[0]!.instrs[0]?.site };
  const fresh = new NewValues(fn.valueCount);
  const instrs: IrInstr[] = [];
  const captured = captures.map((capture) => {
    const result = fresh.next();
    instrs.push({ ...capture, result });
    return result;
  });
  const args = [...captured, ...fn.params.slice(fn.closureSubtype ? 1 : 0).map(({ value }) => value)];
  const cond = [...guesses]
    .map(([position, kind]) => fresh.intrinsic(KINDS[kind].test, args[position]!, place, instrs))
    .reduce((lhs, rhs) => fresh.word({ kind: "binary", op: "i32.and", lhs, rhs }, place, instrs));

  const resultType = fn.resultTypes[0] ?? null;
  const call = (): IrInstrCall => ({
    kind: "call",
    target: refTo(version, general.id, "general"),
    args,
    result: resultType && fresh.next(),
    resultType,
    ...place,
  });
  const [whenGuessed, otherwise] = [call(), call()];
  const then: IrInstr[] = [];
  emitGuessedCall(version, whenGuessed, isNumeric, fresh, then);
  const branch = { cond, then, else: [otherwise], ...place };
  const values: IrValueId[] = [];
  if (resultType) {
    const arms = { thenValue: whenGuessed.result!, elseValue: otherwise.result! };
    values.push(fresh.define({ kind: "if", ...branch, ...arms }, resultType, place, instrs));
  } else instrs.push({ kind: "if.stmt", ...branch, result: null, resultType: null });
  const block: IrBlock = {
    id: asBlockId(0),
    blockArgs: [],
    blockArgTypes: [],
    instrs,
    terminator: { kind: "return", values },
  };
  return { ...fn, valueCount: fresh.valueCount, blocks: [block] };
}

/** Emits `call`, whose arguments have the guessed kinds, as one of the guessed version. */
export function emitGuessedCall(
  version: Version,
  call: IrInstrCall,
  isNumeric: boolean,
  fresh: NewValues,
  out: IrInstr[],
): void {
  const args = call.args.map((value, position) => {
    const kind = version.guesses.get(position);
    return kind ? fresh.intrinsic(KINDS[kind].unwrap, value, call, out) : value;
  });
  const direct = { ...call, target: refTo(version, version.guessed.id, "guessed"), args };
  if (call.result === null || !isNumeric) return void out.push(direct);
  const number = fresh.next();
  out.push({ ...direct, result: number, resultType: F64 }, intrinsicOf("js.number.box", number, call.result, call));
}

/** `fn`, which returns numbers in general values, with the numbers themselves as its results. */
export function returningNumber(fn: IrFunction): IrFunction {
  const fresh = new NewValues(fn.valueCount);
  const unbox = (value: IrValueId, place: Pick<IrInstr, "site">, out: IrInstr[]) =>
    fresh.intrinsic("js.number.unbox", value, place, out);
  const rewritten = rewriteBlocks(fn, (instr, out) =>
    out.push(instr.kind === "early.return" ? { ...instr, value: unbox(instr.value!, instr, out) } : instr),
  );
  const blocks = rewritten.map((block) => {
    if (block.terminator.kind !== "return") return block;
    const instrs = [...block.instrs];
    const terminator = mapTerminatorUses(block.terminator, (value) => unbox(value, block.terminator, instrs));
    return { ...block, instrs, terminator };
  });
  return { ...fn, blocks, valueCount: fresh.valueCount, resultTypes: [F64] };
}
