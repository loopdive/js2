// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { BUILTIN_REALM_INITIALIZED as ready } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { i32Const as n } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr, RecordFactory } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import {
  type CodeEntry,
  type Packed,
  type PackedCode,
  type PackedStorage,
  unpackFunction,
} from "../../../wasm/physical/packed-code.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { factoryAt, readyTypes } from "./realm-factories.js";
import { literal, protocol, type Realm, testsReady } from "./realm-protocol.js";

/**
 * What is known of the realm's state at a place, ordered by implication. In particular even a successful initializer
 * call need not prove `Ready` (reentry, including after a trap).
 */
const Unknown = 0,
  Live = 1,
  Ready = 2;

const CALLS = new Set<string>(["call", "return_call"]);

/** What is known where each function is entered. */
class Entries {
  readonly facts = new Map<number, number>();
  readonly #pending: number[] = [];

  /** Each way in can only weaken what is known. */
  enter(target: number, fact = Unknown): void {
    if ((this.facts.get(target) ?? Infinity) <= fact) return;
    this.facts.set(target, fact);
    this.#pending.push(target);
  }
  next(): number | undefined {
    return this.#pending.pop();
  }
}

/** Whether the state only ever changes as {@link protocol} says. */
function followsProtocol({ code, ...mod }: PackedStorage, { state, initialize }: Realm): boolean {
  const cell = mod.globals[state];
  const start = mod.functions[initialize];
  if (mod.imports.length || cell?.type.kind !== "i32" || !cell.mutable || !start) return false;
  if (cell.init.length !== 1 || !literal(cell.init[0] as NeutralInstr, 0)) return false;
  if (mod.exports.some(({ desc }) => desc.kind === "global" && desc.index === state)) return false;
  if (!protocol(unpackFunction(code, start).body, state)) return false;
  const setsState = (row: number) => code.name(row) === "global.set" && code.word(row, 0) === state;
  return !mod.functions.some((fn) => fn !== start && code.some(fn.list, setsState));
}

/** Enters every function that code outside or an unknown caller can call, and answers the factories of the realm by the type that they make. */
function openEntries(mod: PackedStorage, realm: Realm, entries: Entries): Map<number, RecordFactory> {
  const { code } = mod;
  const index = (handle: Parameters<typeof physicalFunctionIndex>[1]) => physicalFunctionIndex(mod, handle);
  for (const { desc } of mod.exports) if (desc.kind === "func") entries.enter(index(desc.index));
  if (mod.startFuncIdx !== undefined) entries.enter(index(mod.startFuncIdx));
  for (const { funcIndices } of mod.elements) for (const handle of funcIndices) entries.enter(index(handle));
  for (const handle of mod.declaredFuncRefs) entries.enter(index(handle));
  const factories = new Map<number, RecordFactory>();
  const add = (made: RecordFactory | undefined) => {
    if (made?.state === realm.state && made.initialize === realm.initialize) factories.set(made.record, made);
  };
  for (const { init } of mod.globals)
    walkInstructionDag(init, (op) => {
      if (op.op === "function.value") entries.enter(index(op.function));
      else if (op.op === "record.new") add(op.factory);
    });
  for (const [id, { list, exported }] of mod.functions.entries()) {
    if (exported) entries.enter(id);
    code.walk(list, (row) => {
      if (code.name(row) === "function.value") entries.enter(index(code.word(row, 0)));
      else add(factoryAt(code, row));
    });
  }
  // No optimization of bootstrap itself. Its calls include failure paths.
  code.walk(mod.functions[realm.initialize]!.list, (row) => {
    if (CALLS.has(code.name(row))) entries.enter(index(code.word(row, 0)));
  });
  return factories;
}

/** The code before the step, and what is known of its functions and types. */
interface Program {
  readonly code: PackedCode;
  readonly realm: Realm;
  /** The function that a row calls, if it calls one. */
  readonly target: (row: number) => number | undefined;
  /** Whether the row is an `if` that only starts the realm. */
  readonly starts: (row: number) => boolean;
  /** The functions after which the realm has at least begun to start. */
  readonly starting: ReadonlySet<number>;
  readonly calls: (list: number) => boolean;
  readonly witness: ReturnType<typeof readyTypes>;
}

function programOf(mod: PackedStorage, realm: Realm, factories: ReadonlyMap<number, RecordFactory>): Program {
  const { code } = mod;
  const isCall = (row: number) => CALLS.has(code.name(row));
  const target = (row: number) => (isCall(row) ? physicalFunctionIndex(mod, code.word(row, 0)) : undefined);
  const starts = (row: number) => {
    const kept = code.kept(row);
    if (kept?.instr.op !== "if" || kept.instr.blockType.kind !== "empty") return false;
    const [then, other] = kept.nested;
    if (code.end(then!) - code.start(then!) !== 1 || (other !== undefined && !code.isEmpty(other))) return false;
    return code.name(code.start(then!)) === "call" && target(code.start(then!)) === realm.initialize;
  };
  const starting = new Set([realm.initialize]);
  for (const [id, { list }] of mod.functions.entries()) {
    const [row, end] = [code.start(list), code.end(list)];
    if (row + 3 < end && testsReady(code, row, end, realm.state) === "i32.ne" && starts(row + 3)) starting.add(id);
  }
  const witness = readyTypes(mod, factories);
  return { code, realm, target, starts, starting, calls: code.holding(isCall), witness };
}

/**
 * Walks a function that is entered where `entry` is known. It tells `called` what is known at each call, or answers the
 * function without the tests that are decided.
 *
 * The straight-line fact survives arbitrary calls. Inside nested arms only inherit the enclosing fact, never transfer a
 * new fact back out across a possible branch, loop exit or exception.
 */
function walkRealmState(
  { code, realm, target, starts, starting, calls, witness }: Program,
  root: number,
  entry: number,
  called?: (target: number, fact: number) => void,
): number {
  const emit = !called;
  /** By list and by what is known before it. */
  const versions = Array.from({ length: 3 }, () => new Map<number, number>());

  /** Whether the test or cast in `row` leaves an object of a type that shows that the realm is there. */
  const showsReady = (row: number, end: number): boolean => {
    const op = code.name(row);
    if (code.isMarked(row, "nullable") || !witness?.accepted.has(code.word(row, 0))) return false;
    return op === "object.as" || (row + 2 < end && code.name(row + 1) === "i32.eqz" && code.name(row + 2) === "br_if");
  };
  /**
   * Whether the type test behind the branch in `row` declines to the same label. It already excludes every receiver from
   * before the start of the realm, so it makes the test of the state unnecessary.
   */
  const isRepeated = (row: number, end: number): boolean =>
    row + 4 < end &&
    code.name(row + 1) === "local.get" &&
    code.name(row + 2) === "object.is" &&
    showsReady(row + 2, end) &&
    code.word(row + 4, 0) === code.word(row, 0);

  function scan(list: number, fact: number): number {
    if (!emit && !calls(list)) return list;
    const versionsHere = versions[fact]!;
    const known = versionsHere.get(list);
    if (known !== undefined) return known;
    const [start, end] = [code.start(list), code.end(list)];
    let row = start;
    // A shared block gets one version for each way into it, by what is known there. Only the first may be the block
    // itself: two versions without changes would look shared again to the passes behind this one.
    /** What the list becomes, once that is not the list itself. */
    let out: CodeEntry[] | undefined = emit && versions.some((version) => version.has(list)) ? [] : undefined;
    /** Puts `entries` in the place of the rows from `row` up to `next`. */
    const replace = (next: number, ...entries: CodeEntry[]) => {
      if (emit) (out ??= Array.from({ length: row - start }, (_, at) => start + at)).push(...entries);
      row = next;
    };
    const keep = (next: number) => {
      if (out) for (; row < next; row++) out.push(row);
      row = next;
    };
    /** Goes on behind `row` with a version of each list nested in it. */
    const take = (version: (inner: number, at: number) => number) => {
      const old = code.nestedIn(row);
      if (!old.length) return keep(row + 1);
      const nested = Array.from(old, version);
      // The columns can have moved.
      const isSame = !emit || code.nestedIn(row).every((inner, at) => inner === nested[at]);
      if (isSame) keep(row + 1);
      else replace(row + 1, { of: row, nested });
    };

    while (row < end) {
      const op = code.name(row);
      if (op === "object.as" || op === "object.is") {
        if (showsReady(row, end)) fact = Ready;
      } else if (op === "if" && witness?.gates.has(row)) {
        if (fact !== Ready)
          replace(row, { op: "global.get", index: realm.state }, n(ready), { op: "i32.eq" }, { op: "i32.and" });
        take((inner, arm) => scan(inner, arm ? fact : Ready));
        continue;
      } else if (CALLS.has(op)) {
        const callee = target(row)!;
        called?.(callee, fact);
        if (starting.has(callee)) fact = Math.max(fact, Live);
      }
      const test = op === "global.get" ? testsReady(code, row, end, realm.state) : undefined;
      if (!test) {
        take((inner) => scan(inner, fact));
        continue;
      }
      const user = row + 3;
      const use = user < end ? code.name(user) : undefined;
      const branches = use === "br_if" && test === "i32.ne";
      if (use === "if" && test === "i32.ne" && starts(user)) {
        if (fact === Unknown) keep(user + 1);
        else replace(user + 1);
        fact = Math.max(fact, Live);
      } else if (fact === Ready) replace(user, n(test === "i32.eq" ? 1 : 0));
      else if (branches && isRepeated(user, end)) replace(user + 1);
      else {
        keep(user);
        if (branches) fact = Ready;
        else if (use === "if") {
          const readyArm = test === "i32.eq" ? 0 : 1;
          take((inner, arm) => scan(inner, arm === readyArm ? Ready : fact));
        }
      }
    }
    const version = out ? code.add(out) : list;
    versionsHere.set(list, version);
    return version;
  }
  return scan(root, entry);
}

/**
 * (#10127) `mod` without the tests of the realm's state that are decided where they stand. It leaves the lists as they
 * are, since functions share them, and writes new ones for what it changes.
 */
export function carryRealmState<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  realm: Realm,
): Packed<M> {
  if (!followsProtocol(mod, realm)) return mod;
  const entries = new Entries();
  const program = programOf(mod, realm, openEntries(mod, realm, entries));
  for (let id = entries.next(); id !== undefined; id = entries.next())
    if (id !== realm.initialize)
      walkRealmState(program, mod.functions[id]!.list, entries.facts.get(id)!, (target, fact) =>
        entries.enter(target, fact),
      );
  const functions = mod.functions.map((fn, id) => {
    const entry = entries.facts.get(id);
    if (id === realm.initialize || (entry === undefined && !program.witness)) return fn;
    const list = walkRealmState(program, fn.list, entry ?? Unknown);
    return list === fn.list ? fn : { ...fn, list };
  });
  return { ...mod, functions };
}
