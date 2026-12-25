// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9569) Gives a function whose parameters come from outside a version for the kinds that its body seems to want:
 *
 *     function f(n) { …n… }   →   function f(n) { return isNumber(n) ? box(f$guessed(unbox(n))) : f$general(n); }
 *
 * The kinds are tested once, at the entry. Inside the guessed version they are proven, so nothing tests them again, not
 * in its loops and not in a call of itself. A call whose arguments are known to have the kinds goes to that version
 * directly, which moves the test further out, to the caller that gets the values from outside.
 */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { parameterGuesses, type GuessedKind } from "../analysis/parameter-guesses.js";
import { isPlainCarrier } from "../core/node-questions.js";
import type { IrDerivedUnitProvenance, IrUnitId } from "../identity.js";
import { forEachInstrDeep, type IrFunction, type IrInstr, type IrInstrCall, type IrValueId } from "../nodes.js";
import { mapPreparedValues, preparedCarrier, rewriteByPath } from "../program/prepared-value-flow.js";
import { retireAllocsIn } from "./alloc-discipline.js";
import {
  emitGuessedCall,
  entryOf,
  generalBody,
  guessedBody,
  returningNumber,
  versionOf,
  type Version,
} from "./function-versions.js";
import { NewValues } from "./new-values.js";

type Versions = ReadonlyMap<IrUnitId, Version>;

export interface GuessedModule {
  readonly functions: readonly IrFunction[];
  readonly derivedUnits: readonly IrDerivedUnitProvenance[];
}

/** What the pass asks the pipeline to do with the functions that it made. */
export interface GuessPasses {
  readonly simplify: (functions: readonly IrFunction[]) => readonly IrFunction[];
  readonly foldTests: (functions: readonly IrFunction[]) => readonly IrFunction[];
}

/** `functions` are all of the program. */
export function guessParameters(
  functions: readonly IrFunction[],
  { simplify, foldTests }: GuessPasses,
  registry?: AllocSiteRegistry,
): GuessedModule {
  const versions = new Map<IrUnitId, Version>();
  for (const [fn, guesses] of parameterGuesses(functions)) {
    const version = versionOf(fn, guesses);
    if (version) versions.set(fn.unitId, version);
  }
  if (versions.size === 0) return { functions, derivedUnits: [] };

  // Take every version's result for a number. Where one is none, its callers cannot rely on it, so all are made again.
  const numeric = new Set([...versions].filter(([, { fn }]) => isPlainCarrier(fn.resultTypes[0])).map(([id]) => id));
  let made: readonly IrFunction[];
  for (;;) {
    const bodies = [...versions.values()].map((version) => guessedBody(version, registry));
    made = simplify(foldTests(simplify(foldTests(withDirectCalls(bodies, versions, numeric)))));
    const others = notNumeric(made, versions, numeric);
    if (others.length === 0) break;
    for (const id of others) numeric.delete(id);
    for (const fn of made) retire(fn, registry);
  }
  const guessed = [...versions.keys()].map((id, at) => (numeric.has(id) ? returningNumber(made[at]!) : made[at]!));
  const others = functions.flatMap((fn) => {
    const version = versions.get(fn.unitId);
    if (!version) return [fn];
    const general = generalBody(version, registry);
    retire(fn, registry);
    return [entryOf(version, numeric.has(fn.unitId)), general];
  });
  const known = new Set(functions);
  const rest = withDirectCalls(others, versions, numeric);
  const simplified = simplify([...rest.filter((fn) => !known.has(fn)), ...guessed]);
  let next = 0;
  return {
    functions: [...rest.map((fn) => (known.has(fn) ? fn : simplified[next++]!)), ...simplified.slice(-guessed.length)],
    derivedUnits: [...versions.values()].flatMap((version) => [version.guessed, version.general]),
  };
}

function retire(fn: IrFunction, registry: AllocSiteRegistry | undefined): void {
  for (const { instrs } of fn.blocks) for (const instr of instrs) retireAllocsIn(instr, registry);
}

/** Calls of the guessed versions where the kinds of the arguments are known. */
function withDirectCalls(
  functions: readonly IrFunction[],
  versions: Versions,
  numeric: ReadonlySet<IrUnitId>,
): readonly IrFunction[] {
  const callers = new Map(functions.filter((fn) => callsVersion(fn, versions)).map((fn) => [fn, fn]));
  mapPreparedValues([...callers.keys()], (values) => {
    const fresh = new NewValues(values.fn.valueCount);
    const next = rewriteByPath(
      values,
      (instr, scope) => {
        const version = versionCalled(instr, versions);
        if (!version) return undefined;
        const { args } = instr as IrInstrCall;
        const isKind = (value: IrValueId, kind: GuessedKind) =>
          preparedCarrier(values.types.get(value)) && scope.kindsOf(value).every((held) => held === kind);
        if (![...version.guesses].every(([position, kind]) => isKind(args[position]!, kind))) return undefined;
        const out: IrInstr[] = [];
        emitGuessedCall(version, instr as IrInstrCall, numeric.has(version.fn.unitId), fresh, out);
        return out;
      },
      () => fresh.valueCount,
    );
    callers.set(values.fn, next);
  });
  return functions.map((fn) => callers.get(fn) ?? fn);
}

function callsVersion({ blocks }: IrFunction, versions: Versions): boolean {
  let found = false;
  for (const { instrs } of blocks)
    for (const instr of instrs)
      forEachInstrDeep(instr, (nested) => (found ||= versionCalled(nested, versions) !== undefined));
  return found;
}

/** A closure is called with itself as the first argument, by the dispatcher only. */
function versionCalled(instr: IrInstr, versions: Versions): Version | undefined {
  if (instr.kind !== "call" || instr.target.binding.kind !== "unit") return undefined;
  const version = versions.get(instr.target.binding.unitId);
  return version?.fn.closureSubtype ? undefined : version;
}

/** The functions among `numeric` whose version returns something else than a number. `made` has the order of `versions`. */
function notNumeric(
  made: readonly IrFunction[],
  versions: Versions,
  numeric: ReadonlySet<IrUnitId>,
): readonly IrUnitId[] {
  const areNumbers = mapPreparedValues(made, ({ fn, kindsOf }) =>
    returnedValues(fn).every((value) => value !== undefined && kindsOf(value).every((kind) => kind === "number")),
  );
  return [...versions.keys()].filter((id, at) => numeric.has(id) && !areNumbers[at]);
}

function returnedValues(fn: IrFunction): readonly (IrValueId | undefined)[] {
  const returned: (IrValueId | undefined)[] = [];
  for (const { instrs, terminator } of fn.blocks) {
    for (const instr of instrs)
      forEachInstrDeep(instr, (nested) => {
        if (nested.kind === "early.return") returned.push(nested.value ?? undefined);
      });
    if (terminator.kind === "return") returned.push(terminator.values[0]);
  }
  return returned;
}
