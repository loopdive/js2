// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8016) The physical shape of a Prepared module's host boundary. Start-up is one function, run as the Wasm start
// function or exported as `__module_init` for the host to call. When the host calls it, nothing stands between the
// host and the program, so a module that must keep "start-up once, then exports" (`moduleEnforcesStartup`) gets a
// private state global, and each exported unit an entry that the export names instead of the unit:
//
//   __module_init    if state == EVALUATED: return
//                    if state != FRESH: __module_closed()
//                    state = STARTED; call each start-up unit in order; state = EVALUATED
//   entry of f       if state != EVALUATED: __module_closed()
//                    f(arguments...)
//   __module_closed  unreachable
//
// A start-up that throws or traps leaves STARTED, so from then on every entry and `__module_init` trap. Program code
// calls units directly and never passes an entry. The writers below are the readers' template: a reader accepts a
// body only when rebuilding it from the functions it calls gives the same instructions.
import { walkInstructionDag, walkInstructions } from "../../../wasm/model/instruction-walk.js";
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type {
  ExportableReservation,
  FunctionReservation,
  GlobalReservation,
  PhysicalFunctionSignature,
  PhysicalModuleReservations,
  PhysicalModuleStorage,
} from "../../../wasm/physical/module-reservations.js";
import { capturePhysicalDataSnapshot, matchesPhysicalDataSnapshot } from "../../../wasm/physical/data-snapshot.js";
import { importCount, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";

const FRESH = 0;
const STARTED = 1;
const EVALUATED = 2;
const NO_VALUES: PhysicalFunctionSignature = { params: [], results: [] };

export interface ModuleBoundaryRequest {
  /**
   * The start-up units, in evaluation order: at least one, but for a program on a library, since a program without
   * start-up code has no boundary.
   */
  readonly startup: readonly FunctionReservation[];
  /** (#8635) "library": the start-up is a compiled library's, which a program on top of it calls. */
  readonly invocation: "wasm-start" | "deferred-export" | "library";
  /** (#8635) What a program on a library runs before its units: the library's start-up, and what that has to find. */
  readonly beforeUnits?: readonly FunctionReservation[];
  /** Set when the module keeps its own life cycle: each unit the host may call, with the signature it was reserved with. */
  readonly exported?: readonly { readonly unit: FunctionReservation; readonly signature: PhysicalFunctionSignature }[];
}

export interface ModuleBoundary {
  readonly request: ModuleBoundaryRequest;
  readonly startup: FunctionReservation;
  readonly guard?: {
    readonly state: GlobalReservation;
    readonly closed: FunctionReservation;
    /** One entry per exported unit, keyed by the unit: every export name of the unit is published through it. */
    readonly entries: ReadonlyMap<FunctionReservation, { readonly token: FunctionReservation; readonly arity: number }>;
  };
  /** Every function the boundary added, in module order. */
  readonly functions: readonly FunctionReservation[];
}

/** The boundary in physical indices: what the presentation and the replay census compare a module against. */
export interface ModuleBoundaryReceipt {
  readonly startup: number;
  readonly beforeUnits: readonly number[];
  readonly guard?: { readonly state: number; readonly closed: number };
  readonly functions: readonly number[];
}

/** How a body names the guard: the state global by its physical index, `__module_closed` by its handle. */
interface GuardRefs {
  readonly state: number;
  readonly closed: FuncHandle;
}

/**
 * Reserve the boundary after every other function. Without the guard this is today's single start-up function, last,
 * under its old key and name, so such a module keeps its bytes.
 */
export function reserveModuleBoundary(tx: PhysicalModuleReservations, request: ModuleBoundaryRequest): ModuleBoundary {
  let guard: ModuleBoundary["guard"];
  if (request.exported) {
    const state = tx.reserveGlobal(
      "physical:module-boundary:state",
      "__module_state",
      { kind: "i32" },
      true,
      "program",
    );
    const closed = tx.reserveFunction("physical:module-boundary:closed", "__module_closed", NO_VALUES, "program");
    const entries = new Map<FunctionReservation, { token: FunctionReservation; arity: number }>();
    for (const { unit, signature } of request.exported) {
      if (entries.has(unit)) continue;
      const key = `physical:module-boundary:entry:${unit.key}`;
      const token = tx.reserveFunction(key, `${unit.object.name}:entry`, signature, "program");
      entries.set(unit, { token, arity: signature.params.length });
    }
    guard = { state, closed, entries };
  }
  const startup =
    request.invocation === "library"
      ? reserveLibraryStartup(tx)
      : tx.reserveFunction("physical:startup-adapter", "__module_init", NO_VALUES, "program");
  const added = guard ? [guard.closed, ...[...guard.entries.values()].map((entry) => entry.token)] : [];
  return { request, startup, ...(guard ? { guard } : {}), functions: [...added, startup] };
}

/** (#8635) A library always has its start-up, so that a program can call it without knowing what it does. */
export const reserveLibraryStartup = (tx: PhysicalModuleReservations): FunctionReservation =>
  tx.reserveFunction("physical:library-startup", "__library_init", NO_VALUES);

/** Write every body, then publish start-up as the Wasm start function or as the `__module_init` export. */
export function fillModuleBoundary(tx: PhysicalModuleReservations, boundary: ModuleBoundary): void {
  const { request, startup, guard } = boundary;
  let refs: GuardRefs | undefined;
  if (guard) {
    refs = { state: tx.physicalIndex(guard.state), closed: guard.closed.handle };
    tx.fillGlobal(guard.state, freshState());
    tx.fillFunction(guard.closed, { locals: [], body: closedBody() });
    for (const [unit, entry] of guard.entries)
      tx.fillFunction(entry.token, { locals: [], body: entryBody(unit.handle, entry.arity, refs) });
  }
  const calls = [...(request.beforeUnits ?? []), ...request.startup].map((unit) => unit.handle);
  tx.fillFunction(startup, { locals: [], body: startupBody(calls, refs) });
  if (request.invocation === "wasm-start") tx.defineStart(startup);
  else if (request.invocation === "deferred-export") tx.defineExport("publication:startup", "__module_init", startup);
}

/** What an export of `target` names: in a module that guards its exports, the entry of the unit; else the unit. */
export function exportedThrough(
  boundary: ModuleBoundary | undefined,
  target: ExportableReservation,
): ExportableReservation | undefined {
  return target.kind === "function" && boundary?.guard ? boundary.guard.entries.get(target)?.token : target;
}

export function moduleBoundaryReceipt(tx: PhysicalModuleReservations, boundary: ModuleBoundary): ModuleBoundaryReceipt {
  const { guard } = boundary;
  return Object.freeze({
    startup: tx.physicalIndex(boundary.startup),
    beforeUnits: Object.freeze((boundary.request.beforeUnits ?? []).map((token) => tx.physicalIndex(token))),
    ...(guard
      ? { guard: Object.freeze({ state: tx.physicalIndex(guard.state), closed: tx.physicalIndex(guard.closed) }) }
      : {}),
    functions: Object.freeze(boundary.functions.map((token) => tx.physicalIndex(token))),
  });
}

/**
 * The functions a start-up body calls, in order, as physical indices: `undefined` unless the body is exactly the one
 * written for `guard` (or, without a guard, for an unguarded module).
 */
export function startupAdapterCalls(
  module: PhysicalModuleStorage,
  fn: WasmFunction,
  guard: ModuleBoundaryReceipt["guard"],
): readonly number[] | undefined {
  const calls = calledFunctions(fn.body);
  let refs: GuardRefs | undefined;
  if (guard) {
    refs = guardRefs(module, guard, calls.shift());
    if (!refs) return undefined;
  }
  return sameBody(fn, startupBody(calls, refs))
    ? calls.map((handle) => physicalFunctionIndex(module, handle))
    : undefined;
}

/**
 * The unit an entry calls, as a physical index: `undefined` unless the body is exactly an entry written for `guard`
 * and the entry has the unit's function type.
 */
export function boundaryEntryTarget(
  module: PhysicalModuleStorage,
  fn: WasmFunction,
  guard: NonNullable<ModuleBoundaryReceipt["guard"]>,
): number | undefined {
  const [closed, unit] = calledFunctions(fn.body);
  const refs = guardRefs(module, guard, closed);
  if (!refs || unit === undefined) return undefined;
  const arity = fn.body.filter((instruction) => instruction.op === "local.get").length;
  const target = physicalFunctionIndex(module, unit);
  const sameType = definedFunction(module, target)?.typeIdx === fn.typeIdx;
  return sameType && sameBody(fn, entryBody(unit, arity, refs)) ? target : undefined;
}

/**
 * Whether the guard the bodies name is the one written: a private, mutable `i32` state that starts FRESH and that only
 * start-up sets, and a `__module_closed` that traps. Reading the bodies alone would accept a module that starts
 * evaluated, never closes, or lets the host reset its state.
 */
export function moduleGuardHolds(module: PhysicalModuleStorage, receipt: ModuleBoundaryReceipt): boolean {
  const { guard } = receipt;
  if (!guard) return false;
  const state = module.globals[guard.state - importCount(module, "global")];
  const closed = definedFunction(module, guard.closed);
  const exported = module.exports.some(
    ({ desc }) =>
      (desc.kind === "global" && desc.index === guard.state) || (desc.kind === "func" && desc.index === guard.closed),
  );
  const setters = module.functions.flatMap((fn, at) =>
    setsGlobal(fn.body, guard.state) ? [importCount(module, "func") + at] : [],
  );
  return (
    state !== undefined &&
    state.type.kind === "i32" &&
    state.mutable &&
    matchesPhysicalDataSnapshot(state.init, capturePhysicalDataSnapshot(freshState())) &&
    closed !== undefined &&
    sameBody(closed, closedBody()) &&
    !exported &&
    setters.length === 1 &&
    setters[0] === receipt.startup
  );
}

function freshState(): NeutralInstr[] {
  return [{ op: "i32.const", value: FRESH }];
}

function closedBody(): NeutralInstr[] {
  return [{ op: "unreachable" }];
}

function startupBody(calls: readonly FuncHandle[], refs: GuardRefs | undefined): NeutralInstr[] {
  const body = calls.map((funcIdx): NeutralInstr => ({ op: "call", funcIdx }));
  if (!refs) return body;
  return [
    { op: "global.get", index: refs.state },
    { op: "i32.const", value: EVALUATED },
    { op: "i32.eq" },
    { op: "if", blockType: { kind: "empty" }, then: [{ op: "return" }] },
    ...closedUnless(refs, FRESH),
    ...setState(refs, STARTED),
    ...body,
    ...setState(refs, EVALUATED),
  ];
}

function entryBody(unit: FuncHandle, arity: number, refs: GuardRefs): NeutralInstr[] {
  return [
    ...closedUnless(refs, EVALUATED),
    ...Array.from({ length: arity }, (_, index): NeutralInstr => ({ op: "local.get", index })),
    { op: "call", funcIdx: unit },
  ];
}

function closedUnless(refs: GuardRefs, state: number): NeutralInstr[] {
  return [
    { op: "global.get", index: refs.state },
    { op: "i32.const", value: state },
    { op: "i32.ne" },
    { op: "if", blockType: { kind: "empty" }, then: [{ op: "call", funcIdx: refs.closed }] },
  ];
}

function setState(refs: GuardRefs, state: number): NeutralInstr[] {
  return [
    { op: "i32.const", value: state },
    { op: "global.set", index: refs.state },
  ];
}

/** The guard as a body names it, when `closed` is the receipt's `__module_closed`. */
function guardRefs(
  module: PhysicalModuleStorage,
  guard: NonNullable<ModuleBoundaryReceipt["guard"]>,
  closed: FuncHandle | undefined,
): GuardRefs | undefined {
  return closed !== undefined && physicalFunctionIndex(module, closed) === guard.closed
    ? { state: guard.state, closed }
    : undefined;
}

function definedFunction(module: PhysicalModuleStorage, index: number): WasmFunction | undefined {
  return module.functions[index - importCount(module, "func")];
}

function setsGlobal(body: WasmFunction["body"], index: number): boolean {
  let sets = false;
  walkInstructionDag(body, (instruction) => {
    if (instruction.op === "global.set" && instruction.index === index) sets = true;
  });
  return sets;
}

function calledFunctions(body: WasmFunction["body"]): FuncHandle[] {
  const calls: FuncHandle[] = [];
  walkInstructions(body, (instruction) => {
    if (instruction.op === "call") calls.push(instruction.funcIdx);
  });
  return calls;
}

function sameBody(fn: WasmFunction, body: NeutralInstr[]): boolean {
  return fn.locals.length === 0 && matchesPhysicalDataSnapshot(fn.body, capturePhysicalDataSnapshot(body));
}
