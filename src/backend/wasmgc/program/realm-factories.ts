// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The types whose objects show that the realm is there, for `realm-state.ts`: every allocation of one runs behind a test
 * of the state, or in a factory that `realm-state.ts` puts behind one.
 */
import { OBJECT_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import type { NeutralInstr, RecordFactory } from "../../../wasm/model/neutral-instructions.js";
import type { PackedCode, PackedStorage } from "../../../wasm/physical/packed-code.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { canonicalTypes } from "./canonical-gc-types.js";
import { closedScalarInterface } from "./closed-projection.js";
import { testsReady } from "./realm-protocol.js";

/** The factory of the allocation in `row`. */
export function factoryAt(code: PackedCode, row: number): RecordFactory | undefined {
  const part = code.part(row);
  return part?.op === "record.new" ? part.factory : undefined;
}

const FIELDS = ["state", "initialize", "object", "record", "createWithPrototype", "view"] as const;
/** Whether the allocation in `row` has the factory `d`, or one that says the same. */
function isMadeBy(code: PackedCode, row: number, d: RecordFactory): boolean {
  const made = factoryAt(code, row);
  return made !== undefined && FIELDS.every((field) => made[field] === d[field]);
}

/** The rows of a list, to match them against a pattern. A row that is not there has no name. */
class Pattern {
  readonly #code: PackedCode;
  readonly #from: number;
  readonly length: number;
  constructor(code: PackedCode, list: number) {
    this.#code = code;
    this.#from = code.start(list);
    this.length = code.end(list) - this.#from;
  }
  row(at: number): number {
    return this.#from + (at < 0 ? this.length + at : at);
  }
  name(at: number) {
    const index = at < 0 ? this.length + at : at;
    return index >= 0 && index < this.length ? this.#code.name(this.#from + index) : undefined;
  }
  /** Whether the row is `op` of the type or number `word`. */
  is(at: number, op: NeutralInstr["op"], word?: number): boolean {
    return this.name(at) !== undefined && this.#code.is(this.row(at), op, word);
  }
  /** The code of an `if` that has no result and does nothing else. */
  onlyArm(at: number): Pattern | undefined {
    const kept = this.name(at) === "if" ? this.#code.kept(this.row(at)) : undefined;
    if (kept?.instr.op !== "if" || kept.instr.blockType.kind !== "empty") return undefined;
    const [then, other] = kept.nested;
    return other === undefined || this.#code.isEmpty(other) ? new Pattern(this.#code, then!) : undefined;
  }
  /** Whether the rows from `from` up to `to` are all one of `ops`. */
  every(from: number, to: number, ops: ReadonlySet<string | undefined>): boolean {
    for (let at = from; at < to; at++) if (!ops.has(this.name(at))) return false;
    return true;
  }
}

const HEADER = new Set<string | undefined>(["local.get", "i32.const", "object.is_null", "sequence.new_default"]);
const PURE = new Set<string | undefined>(["i32.const", "object.null", "global.get"]);
const VIEW_FIELDS = new Set<string | undefined>(["global.get", "object.null"]);

/** Whether both rows are the same: the same words, or a choice between the same two constants. */
function isSame(code: PackedCode, a: number, b: number): boolean {
  if (code.op[a] !== code.op[b] || code.columnWord(a, 0) !== code.columnWord(b, 0)) return false;
  const [left, right] = [code.nestedIn(a), code.nestedIn(b)];
  if (!left.length) return code.columnWord(a, 1) === code.columnWord(b, 1);
  return left.length === 2 && [0, 1].every((arm) => left[arm] === right[arm] && isConstant(code, left[arm]!));
}
const isConstant = (code: PackedCode, list: number) => {
  const arm = new Pattern(code, list);
  return arm.length === 1 && arm.is(0, "i32.const");
};

/**
 * The branch of `createWithPrototype` that allocates the record. Both ways must execute the very same ordinary header.
 * The promoted arm may only add a private view initialized from nulls and globals.
 */
function promotion({ code, functions }: PackedStorage, d: RecordFactory): number | undefined {
  const fn = functions[d.createWithPrototype];
  if (!fn || d.view === undefined || d.view === d.record) return;
  const body = new Pattern(code, fn.list);
  const test = body.onlyArm(3);
  const arm = test?.onlyArm(-1);
  if (!test || !arm || !test.is(-2, "i32.ge_u")) return;
  // A secondary prototype may use a smaller threshold. Only this pure
  // selection on the already non-null prototype can precede promotion.
  if (
    test.length !== 5 &&
    !(
      test.length === 10 &&
      test.is(3, "i32.const") &&
      test.is(4, "local.get", 0) &&
      test.is(5, "record.get", d.object) &&
      code.word(test.row(5), 1) === OBJECT_FIELD.proto &&
      test.is(6, "object.is_null") &&
      test.is(7, "select")
    )
  )
    return;
  if (!body.is(0, "local.get") || !body.is(1, "object.is_null") || !body.is(2, "i32.eqz")) return;
  if (!test.is(0, "local.get") || !test.is(1, "record.get") || !test.is(2, "i32.const")) return;
  if (
    !arm.is(-1, "return") ||
    !arm.is(-2, "record.new", d.record) ||
    !isMadeBy(code, arm.row(-2), d) ||
    !arm.is(-3, "record.new", d.view) ||
    !body.is(-1, "record.new", d.object)
  )
    return;
  const header = body.length - 5;
  if (header < 1 || arm.length <= header + 3 || !arm.every(header, arm.length - 3, VIEW_FIELDS)) return;
  for (let at = 0; at < header; at++) {
    const row = body.row(4 + at);
    if (!HEADER.has(code.name(row)) && code.name(row) !== "if") return;
    if (!isSame(code, row, arm.row(at))) return;
  }
  return test.row(-1);
}

/** Whether the `if` in `row` makes the record of `d` or, with the same prototype, the ordinary object. */
function isFactory(mod: PackedStorage, row: number, d: RecordFactory): boolean {
  const { code } = mod;
  const nested = code.nestedIn(row);
  if (nested.length !== 2) return false;
  const [record, ordinary] = [new Pattern(code, nested[0]!), new Pattern(code, nested[1]!)];
  const isCast = (arm: Pattern) => arm.is(1, "object.as", d.object) && !code.isMarked(arm.row(1), "nullable");
  // The early ordinary path may only bypass pure, nontrapping field
  // initializers. Keep the same prototype cast and its potential trap.
  return (
    record.is(0, "local.get") &&
    isCast(record) &&
    record.every(2, record.length - 1, PURE) &&
    record.is(-1, "record.new", d.record) &&
    isMadeBy(code, record.row(-1), d) &&
    ordinary.length === 3 &&
    ordinary.is(0, "local.get", code.word(record.row(0), 0)) &&
    isCast(ordinary) &&
    ordinary.name(2) === "call" &&
    physicalFunctionIndex(mod, code.word(ordinary.row(2), 0)) === d.createWithPrototype
  );
}

/** The branches that choose the record of `d`, where nothing else can make one before the realm is there. */
function verifiedFactories(mod: PackedStorage, d: RecordFactory, allocates: (list: number) => boolean) {
  const { code } = mod;
  const promoted = promotion(mod, d);
  if (d.view !== undefined && promoted === undefined) return;
  const holds = code.holding((row) => row === promoted);
  if (promoted !== undefined && mod.functions.some((fn, i) => i !== d.createWithPrototype && holds(fn.list))) return;
  for (const { init } of mod.globals) if (init.some((op) => op.op === "record.new" && op.type === d.record)) return;

  const gates = new Set<number>();
  // Inspect *every* context of shared arms. Only an unguarded path needs
  // inspection after a successful check (the state is absorbing).
  const seen = new Set<number>();
  function isGuarded(list: number): boolean {
    // Both the producers and the gates before them hold an allocation.
    if (seen.has(list) || !allocates(list)) return true;
    seen.add(list);
    const end = code.end(list);
    for (let row = code.start(list); row < end; row++) {
      if (testsReady(code, row, end, d.state) === "i32.ne" && row + 3 < end && code.name(row + 3) === "br_if")
        return true;
      const op = code.name(row);
      if (op === "record.new" && code.word(row, 0) === d.record) return false;
      const isChoice = op === "if" && row > code.start(list) && code.name(row - 1) === "i32.lt_u";
      if (row === promoted) gates.add(row);
      else if (d.view === undefined && isChoice && isFactory(mod, row, d)) {
        gates.add(row);
        if (!isGuarded(code.nestedIn(row)[1]!)) return false;
      } else for (const inner of code.nestedIn(row)) if (!isGuarded(inner)) return false;
    }
    return true;
  }
  const makesRecord = (row: number) => code.name(row) === "record.new" && code.word(row, 0) === d.record;
  for (const [id, { list }] of mod.functions.entries())
    if (id === d.initialize ? code.some(list, makesRecord) : !isGuarded(list)) return;
  return gates.size ? gates : undefined;
}

/** The types whose objects show that the realm is there, and the branches that make them so. */
export function readyTypes(mod: PackedStorage, candidates: ReadonlyMap<number, RecordFactory>) {
  if (!candidates.size) return;
  const boundary = closedScalarInterface(mod);
  if (!boundary) return;
  const ids = canonicalTypes(mod.types, new Map(), { id: 0 });
  const allocates = mod.code.holding((row) => mod.code.name(row) === "record.new");
  const gates = new Set<number>();
  const accepted = new Set<number>();
  for (const d of candidates.values()) {
    const type = boundary.flat[d.record]?.definition;
    if (
      type?.kind !== "struct" ||
      !type.final ||
      type.superTypeIdx !== d.object ||
      ids.indexOf(ids[d.record]!) !== ids.lastIndexOf(ids[d.record]!)
    )
      continue;
    const choices = verifiedFactories(mod, d, allocates);
    if (!choices) continue;
    accepted.add(d.record);
    for (const choice of choices) gates.add(choice);
  }
  return accepted.size ? { accepted, gates } : undefined;
}
