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
import { shareDirectEnvironments } from "./direct-environments.js";
import { returnsInputString, withStringGuards } from "./string-identity.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { calledUnit, parameterGuesses, type CallsInside, type GuessedKind } from "../analysis/parameter-guesses.js";
import { forEachBodyInstruction, forEachInLoops, isPlainCarrier, suspendsFunction } from "../core/node-questions.js";
import type { IrDerivedUnitProvenance, IrUnitId } from "../identity.js";
import type { IrFunction, IrInstr, IrInstrCall, IrValueId } from "../nodes.js";
import type { BufferWriter } from "../packed/buffer-writer.js";
import { Kind } from "../packed/codes.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { onPacked, readingOf } from "../packed/reading.js";
import { KIND_ORDER } from "../program/dynamic-value-kinds.js";
import {
  mapPreparedValues,
  preparedCarrier,
  rewriteByPath,
  type PreparedPath,
  type PreparedValues,
} from "../program/prepared-value-flow.js";
import { hasCountedStringAppend } from "../strings/counted-string-append-provenance.js";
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
import { PackedNewValues } from "./new-values.js";

/** The instructions of the greatest function worth a second version. */
const MAX_INSTRUCTIONS = 600;

type Versions = ReadonlyMap<IrUnitId, Version>;

export interface GuessedModule {
  readonly directStringIdentities?: ReadonlySet<IrUnitId>;
  readonly functions: readonly IrFunction[];
  readonly derivedUnits: readonly IrDerivedUnitProvenance[];
}

/** Folds the tests of functions that the pass made or changed, and all that goes with them. */
type Tidy = (functions: readonly IrFunction[]) => readonly IrFunction[];

/** `functions` are all of the program. */
export function guessParameters(
  functions: readonly IrFunction[],
  tidy: Tidy,
  guardRecursiveStrings: boolean,
  registry?: AllocSiteRegistry,
  validate?: (fn: IrFunction) => IrFunction,
): GuessedModule {
  // Only versions need facts about their callers. If there are candidates, all functions still contribute.
  const eligible = functions.filter(canHaveVersions);
  if (!eligible.length) return { functions, derivedUnits: [] };
  const guesses = parameterGuesses(eligible, callsInside(functions));
  // Keep the original inference order. Only an explicit self edge allows a
  // version to use the closure, even when editing a nested owner as well.
  const updates = new Map<IrFunction, { body: IrFunction; forwarded: boolean }>();
  if (registry && validate && guesses.size) {
    const candidates = new Set<IrUnitId>();
    for (const fn of guesses.keys()) if (fn.closureSubtype) candidates.add(fn.unitId);
    if (candidates.size) functions = shareDirectEnvironments(functions, registry, validate, { candidates, updates });
  }
  const versions = new Map<IrUnitId, Version>();
  for (const [fn, kinds] of guesses) {
    const update = updates.get(fn);
    const version = versionOf(update?.body ?? fn, kinds, update?.forwarded);
    if (version) versions.set(fn.unitId, version);
  }
  if (versions.size === 0) return { functions, derivedUnits: [] };

  const identities = stringIdentities(versions, tidy, registry);
  const directStringIdentities = new Set([...identities].filter((id) => directlyCallable(id, versions)));
  const { made, numeric } = guessedVersions(versions, tidy, registry);
  const others = functions.flatMap((fn) => {
    const version = versions.get(fn.unitId);
    if (!version) return [fn];
    const general = generalBody(version, registry);
    retire(fn, registry);
    const entry = entryOf(version, numeric.has(fn.unitId), identities.has(fn.unitId));
    // A recursive string leaf can return its argument without reentering the dispatcher.
    const body =
      guardRecursiveStrings && directStringIdentities.has(fn.unitId)
        ? withStringGuards(general, new Set([fn.unitId]))
        : general;
    return [entry, body];
  });
  // A string version already tests the argument at entry. Reuse its simplified
  // body for the caller proof without adding a second guard to its fallback.
  for (const [id, fn] of made)
    if (
      fn.params.length === 1 &&
      fn.params[0]!.type.kind === "string" &&
      directlyCallable(id, versions) &&
      returnsInputString(fn)
    )
      directStringIdentities.add(id);
  const guessed = [...made].map(([id, fn]) => (numeric.has(id) ? tidy([returningNumber(fn)])[0]! : fn));
  return {
    directStringIdentities,
    functions: [...withDirectCalls(others, versions, numeric, tidy), ...guessed],
    derivedUnits: [...versions.values()].flatMap((version) => [version.guessed, version.general]),
  };
}

/** Try only unary numeric versions that already test their input for a
 * string. The trial is used for proof only and never enters the module. */
function stringIdentities(versions: Versions, tidy: Tidy, registry?: AllocSiteRegistry) {
  const identities = new Set<IrUnitId>();
  for (const [id, version] of versions) {
    const { body, guesses } = version;
    const input = body.params[0]?.value;
    if (
      body.params.length !== 1 ||
      guesses.get(0) !== "number" ||
      body.resultTypes.length !== 1 ||
      !(body.resultTypes[0]?.kind === "string" || isPlainCarrier(body.resultTypes[0])) ||
      !body.blocks[0]!.instrs.some(
        (op) => op.kind === "intrinsic" && op.id === "js.value.is_string" && op.args[0] === input,
      )
    )
      continue;
    const trial = guessedBody({ ...version, guesses: new Map([[0, "string"]]) }, registry);
    const simplified = withDirectCalls([trial], new Map(), new Set(), tidy, true)[0]!;
    if (returnsInputString(simplified)) identities.add(id);
    retire(simplified, registry);
  }
  return identities;
}

/** What the calls inside pass, as far as they show it: a value of any kind may come from outside, as the guess is about. */
function callsInside(functions: readonly IrFunction[]): CallsInside {
  const passed = new Map<IrUnitId, Map<number, Set<string>>>();
  const knownInLoops = new Map<IrUnitId, Set<number>>();
  const recursive = new Set<IrUnitId>();
  mapPreparedValues(functions, ({ fn, types, kindsOf }) => {
    /** The boxed values that calls of other functions pass, with the kinds they can have. */
    const ofArguments =
      (visit: (callee: IrUnitId, position: number, kinds: readonly string[]) => void) =>
      (instr: IrInstr): void => {
        const callee = calledUnit(instr);
        // A function that calls itself may only hand on what it got.
        if (callee === fn.unitId) recursive.add(callee);
        else if (callee !== undefined)
          (instr as IrInstrCall).args.forEach((value, position) => {
            if (preparedCarrier(types.get(value))) visit(callee, position, kindsOf(value));
          });
      };
    forEachBodyInstruction(
      fn,
      ofArguments((callee, position, kinds) => {
        if (kinds.length === KIND_ORDER.length) return;
        const byPosition = passed.get(callee) ?? new Map<number, Set<string>>();
        passed.set(callee, byPosition);
        byPosition.set(position, new Set([...(byPosition.get(position) ?? []), ...kinds]));
      }),
    );
    forEachInLoops(
      fn,
      ofArguments((callee, position, kinds) => {
        if (kinds.length === 1) knownInLoops.set(callee, (knownInLoops.get(callee) ?? new Set<number>()).add(position));
      }),
    );
  });
  return { passed, knownInLoops, recursive };
}

function canHaveVersions(fn: IrFunction): boolean {
  if (fn.asyncRuntime || fn.realmOfParameter !== undefined || suspendsFunction(fn)) return false;
  if (hasCountedStringAppend(fn) || !fn.params.some(({ type }) => isPlainCarrier(type))) return false;
  const packed = readingOf(fn);
  const instructions = packed.inOrder();
  if (instructions.length > MAX_INSTRUCTIONS) return false;
  for (const instr of instructions) if (packed.operationOf(instr) === Kind["raw.wasm"]) return false;
  return true;
}

/**
 * The guessed versions, and which of them only return numbers. At first all are taken to do so. The callers of one that
 * does not relied on it, so they are made again, and only they.
 */
function guessedVersions(versions: Versions, tidy: Tidy, registry: AllocSiteRegistry | undefined) {
  const numeric = new Set([...versions].filter(([, { fn }]) => isPlainCarrier(fn.resultTypes[0])).map(([id]) => id));
  const made = new Map<IrUnitId, IrFunction>();
  for (let pending = [...versions.keys()]; pending.length > 0; ) {
    for (const id of pending) if (made.has(id)) retire(made.get(id)!, registry);
    const bodies = pending.map((id) => guessedBody(versions.get(id)!, registry));
    const direct = withDirectCalls(bodies, versions, numeric, tidy, true);
    pending.forEach((id, at) => made.set(id, direct[at]!));
    const areNumbers = mapPreparedValues(direct, returnsNumbers);
    const wrong = new Set(pending.filter((id, at) => numeric.has(id) && !areNumbers[at]));
    for (const id of wrong) numeric.delete(id);
    const wrongVersions = new Set([...wrong].map((id) => versions.get(id)!.guessed.id));
    pending = [...made].filter(([, fn]) => calls(fn, (unitId) => wrongVersions.has(unitId))).map(([id]) => id);
  }
  return { made, numeric };
}

function retire(fn: IrFunction, registry: AllocSiteRegistry | undefined): void {
  for (const { instrs } of fn.blocks) for (const instr of instrs) retireAllocsIn(instr, registry);
}

/**
 * Calls the guessed versions where the kinds of the arguments are known. The result of one such call may be the argument
 * of the next, so what changed is looked at again.
 */
function withDirectCalls(
  functions: readonly IrFunction[],
  versions: Versions,
  numeric: ReadonlySet<IrUnitId>,
  tidy: Tidy,
  freshVersions = false,
): readonly IrFunction[] {
  const latest = [...functions];
  const update = (batch: number[], rewrite: Tidy) => {
    const next = rewrite(batch.map((at) => latest[at]!));
    return batch.filter((at, i) => {
      if (latest[at] === next[i]) return false;
      latest[at] = next[i]!;
      return true;
    });
  };
  // Each folded test can expose a new result kind. Stop at stable bodies or leave the remaining tests in place.
  const simplify = (batch: number[]) => {
    for (let round = 0; batch.length && round < 8; round++) batch = update(batch, tidy);
  };
  const isCallable = (unitId: IrUnitId) => directlyCallable(unitId, versions) !== undefined;
  let pending = [...latest.keys()];
  if (freshVersions) simplify(pending);
  while (pending.length) {
    const callers = pending.filter((at) => calls(latest[at]!, isCallable));
    if (!callers.length) break;
    pending = update(callers, (batch) =>
      mapPreparedValues(batch, (values) => directCallsIn(values, versions, numeric)),
    );
    simplify(pending);
  }
  return latest;
}

function directCallsIn(values: PreparedValues, versions: Versions, numeric: ReadonlySet<IrUnitId>): IrFunction {
  const direct = (packed: PackedFunction, instr: number, scope: PreparedPath, out: BufferWriter): boolean => {
    const call = packed.sources[instr]!;
    const callee = calledUnit(call);
    const version = callee && directlyCallable(callee, versions);
    if (!version) return false;
    const isKind = (value: number, kind: GuessedKind) =>
      preparedCarrier(values.types.get(value as IrValueId)) &&
      scope.kindsOf(value as IrValueId).every((held) => held === kind);
    for (const [position, kind] of version.guesses) if (!isKind(packed.operandOf(instr, position), kind)) return false;
    emitGuessedCall(version, call as IrInstrCall, numeric.has(version.fn.unitId), new PackedNewValues(packed), out);
    return true;
  };
  return onPacked(values.fn, (packed) =>
    rewriteByPath(values, packed, (instr, scope, out) => direct(packed, instr, scope, out)),
  );
}

/** A closure is called with itself as the first argument, by the dispatcher only. */
function directlyCallable(unitId: IrUnitId, versions: Versions): Version | undefined {
  const version = versions.get(unitId);
  return version?.fn.closureSubtype ? undefined : version;
}

function calls(fn: IrFunction, isCallee: (unitId: IrUnitId) => boolean): boolean {
  const packed = readingOf(fn);
  for (const instr of packed.inOrder()) {
    const callee = calledUnit(packed.sources[instr]!);
    if (callee !== undefined && isCallee(callee)) return true;
  }
  return false;
}

function returnsNumbers({ fn, kindsOf }: PreparedValues): boolean {
  return returnedValues(fn).every((value) => value !== undefined && kindsOf(value).every((kind) => kind === "number"));
}

function returnedValues(fn: IrFunction): readonly (IrValueId | undefined)[] {
  const returned: (IrValueId | undefined)[] = [];
  const packed = readingOf(fn);
  for (const instr of packed.inOrder()) {
    const source = packed.sources[instr]!;
    if (source.kind === "early.return") returned.push(source.value ?? undefined);
  }
  for (const { terminator } of fn.blocks) if (terminator.kind === "return") returned.push(terminator.values[0]);
  return returned;
}
