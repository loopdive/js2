// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The parts of a function that has a version for guessed kinds of its parameters (#9569): see `guess-parameters.ts`. */
import { createDerivedIrUnitId } from "../../shared/contracts/identity-values.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import type { GuessedKind, ParameterGuesses } from "../analysis/parameter-guesses.js";
import { preparedEntryReceiver } from "../analysis/prepared-field-regions.js";
import type { IntrinsicId } from "../core/intrinsics.js";
import { suspendsFunction } from "../core/node-questions.js";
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
import { Kind } from "../packed/codes.js";
import { readingOf } from "../packed/reading.js";
import { hasCountedStringAppend } from "../strings/counted-string-append-provenance.js";
import { copiedBlocks } from "./copy-function.js";
import { F64, intrinsicOf, NewValues, type InstrSink } from "./new-values.js";
import { CARRIER } from "./number-parts.js";
import { guardedStringCall } from "./string-identity.js";
import { rewriteBlocks } from "./rewriting.js";

/** The instructions of the greatest function worth a second version. */
const MAX_INSTRUCTIONS = 600;

/** The functions of a program, with the units that are versions of others. */
export interface VersionedFunctions {
  readonly functions: readonly IrFunction[];
  readonly derivedUnits: readonly IrDerivedUnitProvenance[];
}

/** Whether the body of `fn` can know a parameter by another value. */
export const canRedefineParameters = (fn: IrFunction): boolean =>
  !fn.asyncRuntime && fn.realmOfParameter === undefined && !suspendsFunction(fn) && !hasCountedStringAppend(fn);

export function canHaveVersions(fn: IrFunction): boolean {
  if (!canRedefineParameters(fn)) return false;
  const packed = readingOf(fn);
  const instructions = packed.inOrder();
  if (instructions.length > MAX_INSTRUCTIONS) return false;
  for (const instr of instructions) if (packed.operationOf(instr) === Kind["raw.wasm"]) return false;
  return true;
}

/** The versions that a function can have, whose place here is a part of the unit id. A guessed one can have versions itself. */
const VERSIONS = ["guessed", "general", "whole", "constant", "called", "caller"] as const;
type VersionName = (typeof VERSIONS)[number];

/** The body of a version: `body`, with places and allocations of its own. */
export function versionBody(
  body: IrFunction,
  { id }: IrDerivedUnitProvenance,
  version: VersionName,
  registry?: AllocSiteRegistry,
): IrFunction {
  const blocks = copiedBlocks(body, id, registry);
  return { ...body, unitId: id, name: `${body.name}$${version}`, exported: false, blocks };
}

/** `count` tells several versions of one name apart. */
export function versionProvenance(parentId: IrUnitId, version: VersionName, count = 0): IrDerivedUnitProvenance {
  const ordinal = VERSIONS.indexOf(version) + count * VERSIONS.length;
  const identity = { parentId, role: "parameter-guess", ordinal } as const;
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
  /** Skip the original closure argument only when all its uses became captures. */
  readonly argumentStart: 0 | 1;
  /** Both bodies receive the captures first, followed by the remaining parameters. */
  readonly body: IrFunction;
  /** By the positions in `body`. */
  readonly guesses: ParameterGuesses;
  readonly guessed: IrDerivedUnitProvenance;
  readonly general: IrDerivedUnitProvenance;
}

export function versionOf(fn: IrFunction, guesses: ParameterGuesses, forwarded = false): Version | undefined {
  const [guessed, general] = [versionProvenance(fn.unitId, "guessed"), versionProvenance(fn.unitId, "general")];
  if (!fn.closureSubtype) return { fn, captures: [], argumentStart: 0, body: fn, guesses, guessed, general };
  const { closureSubtype: _, ...rest } = fn;
  const [entry, ...others] = fn.blocks;
  const self = fn.params[0]!.value;
  const captures = entry!.instrs.filter((instr) => instr.kind === "closure.cap");
  const blocks = [{ ...entry!, instrs: entry!.instrs.filter(({ kind }) => kind !== "closure.cap") }, ...others];
  // Once an immutable recursive capture is gone, both versions can take
  // the existing environment as a normal typed argument.
  const argumentStart = blocks.some((block) => usesValue(block, self)) ? 0 : 1;
  if (!argumentStart && !forwarded) return undefined;
  const captured = captures.map(
    ({ result, resultType, index }): IrParam => ({ value: result!, type: resultType!, name: `capture${index}` }),
  );
  return {
    fn,
    captures,
    argumentStart,
    body: { ...rest, params: [...captured, ...fn.params.slice(argumentStart)], blocks },
    guesses: new Map([...guesses].map(([position, kind]) => [position - argumentStart + captures.length, kind])),
    guessed,
    general,
  };
}

const usesValue = (block: IrBlock, value: IrValueId): boolean =>
  collectTerminatorUses(block).includes(value) ||
  block.instrs.some((instr) => collectUses(instr, { deep: true }).includes(value));

export const refTo = ({ name }: IrFunction, { id }: IrDerivedUnitProvenance, version: VersionName) =>
  irUnitFuncRef({ unitId: id, name: `${name}$${version}` });

/** The version for the guessed kinds: it gets those parameters as what they are, and makes general values of them first. */
export const guessedBody = ({ body, guesses, guessed }: Version, registry?: AllocSiteRegistry): IrFunction =>
  redefiningParameters(
    versionBody(body, guessed, "guessed", registry),
    guesses,
    (kind, { value: result }, value, site) => ({
      type: KINDS[kind].type,
      made: [
        kind === "number"
          ? intrinsicOf("js.number.box", value, result, { site })
          : { kind: "coerce.to_externref", value, result, resultType: CARRIER, site },
      ],
    }),
  );

/**
 * `fn` with other values for the parameters at the positions of `replaced`. What `define` makes, for instance of the new
 * value, gives the value that the body knows the parameter by.
 */
export function redefiningParameters<T>(
  fn: IrFunction,
  replaced: ReadonlyMap<number, T>,
  define: (
    by: T,
    param: IrParam,
    value: IrValueId,
    site: IrInstr["site"],
    fresh: NewValues,
  ) => { type: IrType; made: readonly IrInstr[] },
): IrFunction {
  const first = fn.blocks[0]!.instrs[0];
  const fresh = new NewValues(fn.valueCount);
  const defined: IrInstr[] = [];
  const params = fn.params.map((param, position): IrParam => {
    if (!replaced.has(position)) return param;
    const value = fresh.next();
    const { type, made } = define(replaced.get(position)!, param, value, first?.site, fresh);
    defined.push(...made);
    return { ...param, value, type };
  });
  return { ...fn, params, blocks: withAtEntry(fn.blocks, defined), valueCount: fresh.valueCount };
}

/** `blocks` of a function with `instrs` in front of all that reads a parameter. */
export function withAtEntry([entry, ...others]: readonly IrBlock[], instrs: readonly IrInstr[]): readonly IrBlock[] {
  // Field regions and guarded exits need the installed receiver at entry. Its read takes no arguments.
  const all = entry!.instrs.slice();
  all.splice(preparedEntryReceiver(all[0]) ? 1 : 0, 0, ...instrs);
  return [{ ...entry!, instrs: all }, ...others];
}

/** The version for all other values. */
export const generalBody = ({ body, general }: Version, registry?: AllocSiteRegistry): IrFunction =>
  versionBody(body, general, "general", registry);

/** What stands for the function: it tests its arguments and calls one of the versions. */
export function entryOf(version: Version, isNumeric: boolean, stringIdentity: boolean): IrFunction {
  const { fn, captures, guesses, general } = version;
  const place = { site: fn.blocks[0]!.instrs[0]?.site };
  const fresh = new NewValues(fn.valueCount);
  const instrs: IrInstr[] = [];
  const captured = captures.map((capture) => {
    const result = fresh.next();
    instrs.push({ ...capture, result });
    return result;
  });
  const args = [...captured, ...fn.params.slice(version.argumentStart).map(({ value }) => value)];
  const tests = [...guesses].map(([position, kind]) =>
    fresh.intrinsic(KINDS[kind].test, args[position]!, place, instrs),
  );
  const cond = fresh.all(tests, place, instrs);

  const resultType = fn.resultTypes[0] ?? null;
  const call = (): IrInstrCall => ({
    kind: "call",
    target: refTo(fn, general, "general"),
    args,
    result: resultType && fresh.next(),
    resultType,
    ...place,
  });
  const [whenGuessed, otherwise] = [call(), call()];
  const then: IrInstr[] = [];
  emitGuessedCall(version, whenGuessed, isNumeric, fresh, then);
  const fallback: IrInstr[] = [];
  if (stringIdentity) guardedStringCall(otherwise, fresh, fallback);
  else fallback.push(otherwise);
  const arms = [
    { instrs: then, result: whenGuessed.result },
    { instrs: fallback, result: otherwise.result },
  ] as const;
  return choosing(fn, cond, arms, fresh, instrs);
}

interface Arm {
  readonly instrs: readonly IrInstr[];
  readonly result: IrValueId | null;
}

/** `fn` with a body that runs `instrs` and returns the answer of the first arm where `cond` holds, or that of the second. */
export function choosing(
  { slots: _, ...fn }: IrFunction,
  cond: IrValueId,
  [then, otherwise]: readonly [Arm, Arm],
  fresh: NewValues,
  instrs: IrInstr[],
): IrFunction {
  const place = { site: fn.blocks[0]!.instrs[0]?.site };
  const branch = { cond, then: then.instrs, else: otherwise.instrs, ...place };
  const resultType = fn.resultTypes[0];
  const values: IrValueId[] = [];
  if (resultType) {
    const answers = { thenValue: then.result!, elseValue: otherwise.result! };
    values.push(fresh.define({ kind: "if", ...branch, ...answers }, resultType, place, instrs));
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
  out: InstrSink,
): void {
  const args = call.args.map((value, position) => {
    const kind = version.guesses.get(position);
    return kind ? fresh.intrinsic(KINDS[kind].unwrap, value, call, out) : value;
  });
  const direct = { ...call, target: refTo(version.fn, version.guessed, "guessed"), args };
  if (call.result === null || !isNumeric) return void out.push(direct);
  const number = fresh.next();
  out.push({ ...direct, result: number, resultType: F64 });
  out.push(intrinsicOf("js.number.box", number, call.result, call));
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
