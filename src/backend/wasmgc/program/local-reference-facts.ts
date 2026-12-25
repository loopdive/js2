// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { isTailCall, walkChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import {
  ANY_OBJECT,
  COMPARABLE_OBJECT,
  SMALL_INTEGER,
  type NeutralInstr,
} from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { ForkingMap } from "./forking-map.js";

type Proof = {
  readonly nonNull?: boolean;
  readonly type?: number;
  readonly rejects?: readonly number[];
  readonly global?: number;
};
// The same token denotes the same evaluated reference, even after another
// local is reassigned. Refinements belong to the path, not to the token.
type Value = { readonly id: number; readonly initial: Proof; local?: number };
type FieldReadFrame = { open: boolean; tees?: Map<number, number> };
type FieldRead = { frame: FieldReadFrame; position: number; type: ValType; local?: number };
const MAX_FIELD_SCRATCH = 16;

type Field<T> = { readonly value: T; readonly mutable: boolean };
type Fields<T> = ReadonlyMap<number, Field<T>>;
/**
 * What holds at one point of a path; every branch forks it (#9288). `locals` go by index. `proofs` go by the id of the
 * value and stay when no local holds it any more.
 */
type State = { locals: ForkingMap<Value>; proofs: ForkingMap<Proof>; fields: Map<Value, Fields<Value>> };
type Argument = Proof & { readonly fields?: Fields<Proof> };
type Label = { loop?: true; incoming?: State; floor?: Proof; result?: Proof };
type Condition = {
  readonly known?: boolean;
  readonly value?: Value;
  readonly test?: "null" | "type" | "nullable-type";
  readonly type?: number;
  readonly inverted?: boolean;
};

const empty: Proof = {};
/** Counts the values of one function: small ids keep the map of proofs flat. */
let lastValue = 0;
const newValue = (proof: Proof): Value => ({ id: ++lastValue, initial: proof });
const initial = (): State => ({ locals: ForkingMap.empty(), proofs: ForkingMap.empty(), fields: new Map() });
const fork = (s: State): State => ({ locals: s.locals.fork(), proofs: s.proofs.fork(), fields: new Map(s.fields) });
const fact = (s: State, value: Value): Proof => s.proofs.get(value.id) ?? value.initial;
const prove = (s: State, value: Value, proof: Proof) => s.proofs.set(value.id, proof);
const MAX_REJECTED_TYPES = 8;
const STRUCT_HEAP_TYPE = -21;
const ARRAY_HEAP_TYPE = -22;
function addRejection(old: Proof["rejects"], type: number): Proof["rejects"] {
  return old?.includes(type) || (old?.length ?? 0) >= MAX_REJECTED_TYPES ? old : [...(old ?? []), type];
}
function commonRejections(a: Proof["rejects"], b: Proof["rejects"]): Proof["rejects"] {
  if (!a || !b || a === b) return a === b ? a : undefined;
  const shared = a.filter((type) => b.includes(type));
  return shared.length ? shared : undefined;
}
const common = (a: Proof, b: Proof): Proof => ({
  nonNull: a.nonNull === b.nonNull ? a.nonNull : undefined,
  type: a.type === b.type ? a.type : undefined,
  rejects: commonRejections(a.rejects, b.rejects),
  global: a.global === b.global ? a.global : undefined,
});
const hasProof = (p: Proof) =>
  p.nonNull !== undefined || p.type !== undefined || p.rejects !== undefined || p.global !== undefined;

// Loaded locals keep their own facts when the cell is overwritten.
function forgetMutable(s: State, mayWrite?: (owner: Value, slot: number) => boolean) {
  for (const [owner, row] of s.fields) {
    let kept: Map<number, Field<Value>> | undefined;
    for (const [slot, cell] of row)
      if (cell.mutable && (!mayWrite || mayWrite(owner, slot))) {
        (kept ??= new Map(row)).delete(slot);
      }
    if (kept?.size) s.fields.set(owner, kept);
    else if (kept) s.fields.delete(owner);
  }
}

// Only carry one field level across a call boundary. An unvisited, exposed
// or conflicting caller supplies no field information at all.
function commonArgument(a: Argument, b: Argument): Argument {
  const proof = common(a, b);
  if (!a.fields || !b.fields) return proof;
  const fields = new Map<number, Field<Proof>>();
  for (const [index, left] of a.fields) {
    const right = b.fields.get(index);
    if (!right) continue;
    const value = common(left.value, right.value);
    if (hasProof(value)) fields.set(index, { value, mutable: left.mutable || right.mutable });
  }
  return fields.size ? { ...proof, fields } : proof;
}

const sameProof = (a: Proof, b: Proof) =>
  a.nonNull === b.nonNull && a.type === b.type && a.rejects === b.rejects && a.global === b.global;

/** {@link common}, as one of the two where it says the same: a join keeps what it finds unchanged. */
function joinProofs(a: Proof, b: Proof): Proof {
  const proof = common(a, b);
  if (sameProof(proof, a)) return a;
  return sameProof(proof, b) ? b : proof;
}

function join(a: State | undefined, b: State | undefined): State | undefined {
  if (!a || !b) return a ?? b;
  const out: State = {
    locals: ForkingMap.joined(a.locals, b.locals, (left, right) => {
      const proof = common(fact(a, left), fact(b, right));
      return hasProof(proof) ? newValue(proof) : undefined;
    }),
    // What only one way proved of a value is lost, and its initial proof holds.
    proofs: ForkingMap.joined(a.proofs, b.proofs, joinProofs),
    fields: new Map(),
  };
  for (const [owner, row] of a.fields) {
    const other = b.fields.get(owner);
    if (!other) continue;
    const fields = new Map<number, Field<Value>>();
    for (const [index, cell] of row) {
      if (other.get(index)?.value !== cell.value) continue;
      fields.set(index, cell);
    }
    if (fields.size) out.fields.set(owner, fields);
  }
  return out;
}

function record(label: Label, s: State | undefined, value?: Value) {
  if (!s || label.loop) return;
  label.incoming = join(label.incoming, fork(s));
  if (label.floor) {
    const proof = value ? fact(s, value) : label.floor;
    label.result = label.result ? common(label.result, proof) : proof;
  }
}

function reference(type: ValType | undefined): Value | undefined {
  switch (type?.kind) {
    case "ref":
      return newValue({ nonNull: true, type: type.typeIdx });
    case "ref_null":
      return newValue({ type: type.typeIdx });
    case "ref_extern":
      return newValue({ nonNull: true });
    case "eqref":
      return newValue({ type: COMPARABLE_OBJECT });
    case "anyref":
    case "externref":
    case "funcref":
      return newValue(empty);
  }
}

const nullableReference = (type: ValType) => type.kind !== "ref" && type.kind !== "ref_extern";

function sameReferenceType(a: ValType, b: ValType | undefined): boolean {
  return (
    a.kind === b?.kind && ((a.kind !== "ref" && a.kind !== "ref_null") || ("typeIdx" in b && a.typeIdx === b.typeIdx))
  );
}

function rememberField(s: State, owner: Value, index: number, value: Value, mutable: boolean) {
  const row = s.fields.get(owner);
  // Bound copying on large straight-line generated functions.
  if (row ? row.size >= 16 && !row.has(index) : s.fields.size >= 64) return false;
  s.fields.set(owner, new Map(row).set(index, { value, mutable }));
  return true;
}

// Undefined means no relevant struct writes. Null means arbitrary effects.
// A specific write can affect any receiver compatible with its declared type.
type StructWrite = Pick<Extract<NeutralInstr, { op: "record.set" }>, "type" | "field">;
type StructWrites = Set<StructWrite> | null | undefined;
const MAX_TRACKED_STRUCT_WRITES = 32;

function addStructWrite(writes: StructWrites, write: StructWrite): StructWrites {
  if (writes === null) return null;
  const next = writes ?? new Set<StructWrite>();
  next.add(write);
  return next.size <= MAX_TRACKED_STRUCT_WRITES ? next : null;
}

type Site = { readonly target: number; readonly owner: number; arguments?: readonly Argument[] };
type Calls = {
  readonly sites: WeakMap<NeutralInstr[], Map<number, Site>>;
  readonly analyzesArguments: boolean;
};

// Populations are complete before analysis. An unvisited call (e.g. in a
// shared body or EH arm) still contributes the declared parameter floors.
function callGraph(
  mod: PhysicalModuleStorage<NeutralInstr>,
  signatures: readonly (FuncTypeDef | undefined)[],
  writesReference: (write: StructWrite) => boolean,
) {
  const exposed = new Set<number>();
  const index = (id: number) => physicalFunctionIndex(mod, id);
  for (const { desc } of mod.exports) if (desc.kind === "func") exposed.add(index(desc.index));
  if (mod.startFuncIdx !== undefined) exposed.add(index(mod.startFuncIdx));
  for (const elem of mod.elements) for (const id of elem.funcIndices) exposed.add(index(id));
  for (const id of mod.declaredFuncRefs) exposed.add(index(id));
  function expose(op: NeutralInstr) {
    if (op.op === "function.value") exposed.add(index(op.function));
  }
  for (const global of mod.globals) walkInstructionDag(global.init, expose);
  for (const fn of mod.functions) walkInstructionDag(fn.body, expose);
  const incoming: Site[][] = mod.functions.map(() => []);
  const callers: Set<number>[] = mod.functions.map(() => new Set());
  const writes: StructWrites[] = [];
  const writesByType = new Map<number, Map<number, StructWrite>>();
  function internWrite(write: StructWrite): StructWrite {
    let row = writesByType.get(write.type);
    if (!row) writesByType.set(write.type, (row = new Map()));
    const known = row.get(write.field);
    if (known) return known;
    row.set(write.field, write);
    return write;
  }
  const argumentTypes = signatures.map((sig, id) =>
    !exposed.has(id) && !mod.functions[id]!.exported && sig?.params.some((p) => reference(p)) ? sig.params : undefined,
  );
  const functions: Calls[] = mod.functions.map((fn, owner) => {
    const sites = new WeakMap<NeutralInstr[], Map<number, Site>>();
    const seen = new WeakSet<NeutralInstr[]>();
    let analyzesArguments = false;
    let writesHere: StructWrites;
    function visit(ops: NeutralInstr[]) {
      if (seen.has(ops)) return;
      seen.add(ops);
      for (const [at, op] of ops.entries()) {
        if (op.op === "call" || op.op === "return_call") {
          const target = index(op.funcIdx);
          callers[target]!.add(owner);
          if (argumentTypes[target]) {
            const row = sites.get(ops) ?? new Map<number, Site>();
            const site = { target, owner };
            row.set(at, site);
            sites.set(ops, row);
            incoming[target]!.push(site);
            analyzesArguments = true;
          }
        } else if (op.op === "record.set" && writesHere !== null && writesReference(op)) {
          writesHere = addStructWrite(writesHere, internWrite(op));
        } else if (op.op === "call_indirect" || op.op === "function.call" || op.op === "function.tail_call")
          writesHere = null;
        walkChildren(op, visit);
      }
    }
    visit(fn.body);
    writes[owner] = writesHere;
    return { sites, analyzesArguments };
  });

  // Each function can gain at most MAX_TRACKED_STRUCT_WRITES entries and
  // then become unknown. Reverse edges propagate through recursive groups
  // without recursion or a cutoff that could leave optimistic summaries.
  const pending = new Set<number>();
  for (const [id, effect] of writes.entries()) if (effect !== undefined) pending.add(id);
  while (pending.size) {
    const target = pending.values().next().value!;
    pending.delete(target);
    const effect = writes[target];
    if (effect === undefined) continue;
    for (const caller of callers[target]!) {
      const previous = writes[caller];
      if (previous === null) continue;
      const size = previous?.size;
      let merged: StructWrites = previous;
      if (effect === null) merged = null;
      else
        for (const write of effect) {
          merged = addStructWrite(merged, write);
          if (merged === null) break;
        }
      if (merged === null || merged?.size !== size) {
        writes[caller] = merged;
        pending.add(caller);
      }
    }
  }
  return { functions, incoming, callers, argumentTypes, structWrites: writes };
}

const MAX_CALL_OPERANDS = 32;
type OperandEffect = readonly [pops: number, pushes: number];
const pushOperand: OperandEffect = [0, 1];
const replaceOperand: OperandEffect = [1, 1];
const combineOperands: OperandEffect = [2, 1];
const popOperand: OperandEffect = [1, 0];
const noOperandEffect: OperandEffect = [0, 0];

// Track just the known top suffix of the stack. Unrecognized or structured
// instructions reset it; unknown values from modeled instructions keep their
// positions so they cannot shift a reference to a different argument.
function operandEffect(op: NeutralInstr): OperandEffect | undefined {
  switch (op.op) {
    case "local.get":
    case "global.get":
    case "function.value":
    case "object.null":
    case "value.null":
    case "function.null":
    case "i32.const":
    case "i64.const":
    case "f32.const":
    case "f64.const":
      return pushOperand;
    case "object.as":
    case "object.non_null":
    case "object.is":
    case "object.is_null":
    case "integer.box":
    case "integer.unbox":
    case "local.tee":
    case "record.get":
    case "sequence.length":
    case "sequence.new_default":
    case "i32.eqz":
    case "i32.wrap_i64":
    case "i32.trunc_sat_f64_s":
    case "i32.trunc_sat_f64_u":
    case "f64.convert_i32_s":
    case "f64.convert_i32_u":
      return replaceOperand;
    case "object.same":
    case "sequence.new":
    case "sequence.get":
    case "sequence.get_unsigned":
    case "i32.add":
    case "i32.sub":
    case "i32.mul":
    case "i32.and":
    case "i32.or":
    case "i32.xor":
    case "i32.eq":
    case "i32.ne":
      return combineOperands;
    case "select":
      return [3, 1];
    case "record.set":
      return [2, 0];
    case "sequence.new_fixed":
      return [op.length, 1];
    case "local.set":
    case "global.set":
    case "drop":
      return popOperand;
    case "nop":
      return noOperandEffect;
  }
}

const isTest = (op: NeutralInstr) => op.op === "object.is_null" || op.op === "object.is" || op.op === "object.same";
const referencePush = (op: NeutralInstr | undefined) => op?.op === "local.get" || op?.op === "global.get";
const canExit = (op: NeutralInstr) =>
  op.op === "br" || op.op === "br_if" || op.op === "br_table" || op.op === "br_on_non_null" || op.op === "try_table";
const simplePush = (op: NeutralInstr | undefined) =>
  op?.op === "local.get" || op?.op === "global.get" || op?.op === "i32.const" || op?.op === "object.null";

/** A shared instruction buffer or exception region can have incoming edges
 * other than the lexical predecessor. Its writes are still known, and any
 * external branch conservatively contributes the weakened entry state. */
function inventory(body: NeutralInstr[], writesReference: (write: StructWrite) => boolean) {
  const writes = new WeakMap<NeutralInstr[], Set<number>>();
  const shared = new WeakSet<NeutralInstr[]>();
  const escapes = new WeakSet<NeutralInstr[]>();
  const returns = new WeakSet<NeutralInstr[]>();
  const referenceStores = new WeakSet<NeutralInstr[]>();
  let tests = false;
  let fieldAccesses = 0;
  function visit(ops: NeutralInstr[]) {
    const old = writes.get(ops);
    if (old) {
      shared.add(ops);
      return old;
    }
    const locals = new Set<number>();
    writes.set(ops, locals);
    for (const op of ops) {
      if (isTest(op) || ((op.op === "record.get" || op.op === "record.set") && ++fieldAccesses === 2)) tests = true;
      if (op.op === "record.set" && writesReference(op)) referenceStores.add(ops);
      if (op.op === "local.set" || op.op === "local.tee") locals.add(op.index);
      if (canExit(op)) escapes.add(ops);
      if (op.op === "return" || isTailCall(op)) returns.add(ops);
      walkChildren(op, (child) => {
        for (const index of visit(child)) locals.add(index);
        if (escapes.has(child)) escapes.add(ops);
        if (returns.has(child)) returns.add(ops);
      });
    }
    return locals;
  }
  visit(body);
  return { writes, shared, escapes, returns, referenceStores, optimize: tests };
}

const MAX_CONTEXT_BODY = 512;
const MAX_CONTEXTS_PER_FUNCTION = 64;
const MAX_CONTEXT_TRIALS = 4096;
const MAX_CONTEXT_VARIANTS = 32;
const MAX_CONTEXT_GROWTH = 4096;

// Use encoded instruction occurrences for the size cap, even when the input
// IR physically shares a child array. Stop before traversing large bodies.
function variantCost(fn: WasmFunction<NeutralInstr>): { size: number; tests: number } | undefined {
  const work = [fn.body];
  let size = fn.locals.length;
  let tests = 0;
  while (work.length > 0) {
    for (const op of work.pop()!) {
      if (++size > MAX_CONTEXT_BODY) return;
      if (isTest(op)) tests++;
      walkChildren(op, (child) => work.push(child));
    }
  }
  return { size, tests };
}

function contextKey(args: readonly Argument[]): string {
  const bits = (p: Proof) =>
    `${p.nonNull === undefined ? "" : +p.nonNull}/${p.type ?? ""}/${p.global ?? ""}/${
      p.rejects
        ?.slice()
        .sort((a, b) => a - b)
        .join(",") ?? ""
    }`;
  return args
    .map((a) => {
      const fields =
        a.fields &&
        [...a.fields.keys()]
          .sort((a, b) => a - b)
          .map((key) => {
            const field = a.fields!.get(key)!;
            return `${key}:${+field.mutable}:${bits(field.value)}`;
          });
      return `${bits(a)};${fields?.join(";") ?? ""}`;
    })
    .join("|");
}

// Compare all operands and compiler metadata. Shared original instructions
// compare by identity, retaining even the exact payload of NaN constants.
// A separately constructed NaN or unknown object shape cannot prove equality.
function sameVariantValue(a: unknown, b: unknown, depth = 0): boolean {
  if (typeof a === "number") return !Number.isNaN(a) && Object.is(a, b);
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || depth >= 128) return false;
  if (a instanceof Uint8Array)
    return b instanceof Uint8Array && a.length === b.length && a.every((byte, i) => byte === b[i]);
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
  } else if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype)
    return false;
  const fields = Reflect.ownKeys(a);
  if (fields.length !== Reflect.ownKeys(b).length) return false;
  const left = a as Record<PropertyKey, unknown>;
  const right = b as Record<PropertyKey, unknown>;
  return fields.every((field) => Object.hasOwn(b, field) && sameVariantValue(left[field], right[field], depth + 1));
}

function referenceAnalysis(mod: PhysicalModuleStorage<NeutralInstr>) {
  const types = indexPhysicalTypes(mod.types).entries;
  const definition = (index: number) => {
    const t = types[index]?.definition;
    return t?.kind === "sub" ? t.type : t;
  };
  const parentOf = (type: number) => {
    const d = types[type]?.definition;
    return d?.kind === "sub" ? d.superType : d?.kind === "struct" ? d.superTypeIdx : undefined;
  };
  function category(type: number | undefined) {
    if (type === SMALL_INTEGER) return "i31";
    if (type === STRUCT_HEAP_TYPE) return "struct";
    if (type === ARRAY_HEAP_TYPE) return "array";
    return type === undefined ? undefined : definition(type)?.kind;
  }
  const subtype = (child: number | undefined, parent: number | undefined) => {
    if (parent === undefined) return false;
    if (parent < 0) {
      const kind = category(child);
      if (parent === COMPARABLE_OBJECT || parent === ANY_OBJECT) {
        if (kind === "i31" || kind === "struct" || kind === "array") return true;
        if (parent === ANY_OBJECT && child === COMPARABLE_OBJECT) return true;
      }
      if (parent === STRUCT_HEAP_TYPE && kind === "struct") return true;
      if (parent === ARRAY_HEAP_TYPE && kind === "array") return true;
    }
    for (let depth = 0; child !== undefined && depth < 32; depth++) {
      if (child === parent) return true;
      if (child < 0) return false;
      const base = parentOf(child);
      child = typeof base === "number" ? base : undefined;
    }
    return false;
  };
  const narrow = (old: number | undefined, next: number | undefined) => (subtype(old, next) ? old : (next ?? old));
  const shapes = new Map<number, string>();
  function concreteShape(type: number): string | undefined {
    let shape = shapes.get(type);
    if (shape !== undefined) return shape;
    const d = definition(type);
    const storage = (v: ValType) => (reference(v) ? "ref" : v.kind);
    if (d?.kind === "struct") shape = `struct:${d.fields.map((f) => `${+!!f.mutable}:${storage(f.type)}`).join(",")}`;
    else if (d?.kind === "array") shape = `array:${+!!d.mutable}:${storage(d.element)}`;
    if (shape !== undefined) shapes.set(type, shape);
    return shape;
  }
  function differentFromAncestors(type: number, candidate: string): boolean {
    for (let depth = 0; depth < 32; depth++) {
      const shape = concreteShape(type);
      if (shape === undefined || shape === candidate) return false;
      const parent = parentOf(type);
      if (parent == null || parent === -1) return true;
      if (parent < 0 || parent >= type) return false;
      type = parent;
    }
    return false;
  }
  function disjoint(a: number | undefined, b: number | undefined): boolean {
    if (a === undefined || b === undefined || a === b) return false;
    const left = category(a);
    const right = category(b);
    if (!left || !right) return false;
    if (left !== right) return true;
    // Distinct type indices can be equivalent, including in separate rec
    // groups. Use only a definite difference in the encoded storage shape.
    // Wasm GC has one nominal supertype chain, so check both directions.
    const shapeA = concreteShape(a);
    const shapeB = concreteShape(b);
    return (
      shapeA !== undefined &&
      shapeB !== undefined &&
      differentFromAncestors(a, shapeB) &&
      differentFromAncestors(b, shapeA)
    );
  }
  const excludes = (proof: Proof, type: number | undefined) =>
    disjoint(proof.type, type) || proof.rejects?.some((rejected) => subtype(type, rejected)) === true;
  /** The state on one side of `c`. */
  function refined(s: State, c: Condition | undefined, taken: boolean): State | undefined {
    if (c?.known !== undefined && c.known !== taken) return;
    const out = fork(s);
    if (!c?.value) return out;
    const hit = taken !== !!c.inverted;
    const old = fact(s, c.value);
    if (c.test === "null") prove(out, c.value, { ...old, nonNull: !hit });
    if (c.test === "type" && c.type !== undefined)
      prove(
        out,
        c.value,
        hit
          ? { ...old, nonNull: true, type: narrow(old.type, c.type) }
          : { ...old, rejects: addRejection(old.rejects, c.type) },
      );
    if (c.test === "nullable-type" && c.type !== undefined)
      prove(
        out,
        c.value,
        hit
          ? { ...old, type: narrow(old.type, c.type) }
          : { ...old, nonNull: true, rejects: addRejection(old.rejects, c.type) },
      );
    return out;
  }
  const globals = mod.globals.map((g, global): Proof | undefined => {
    const floor = reference(g.type)?.initial;
    if (!floor || g.mutable) return floor;
    const producer = g.init.at(-1);
    // These final constructors can only publish a non-null reference. Before
    // publication any trap belongs to module initialization, as before.
    switch (producer?.op) {
      case "record.new":
      case "sequence.new":
      case "sequence.new_fixed":
      case "sequence.new_default":
        return { global, nonNull: true, type: producer.type };
      case "integer.box":
        return { global, nonNull: true, type: SMALL_INTEGER };
      case "function.value":
        return { global, nonNull: true, type: floor.type };
      default:
        return { ...floor, global };
    }
  });
  const signatures = mod.functions.map((fn) => {
    const sig = definition(fn.typeIdx);
    return sig?.kind === "func" ? sig : undefined;
  });
  const writesReference = (write: StructWrite) => {
    const type = definition(write.type);
    const field = type?.kind === "struct" ? type.fields[write.field] : undefined;
    switch (field?.type.kind) {
      case "i8":
      case "i16":
      case "i32":
      case "i64":
      case "f32":
      case "f64":
      case "v128":
        return false;
      default:
        return true;
    }
  };
  const canWrite = (state: State, write: StructWrite, owner: Value, slot: number) =>
    slot === write.field && !disjoint(fact(state, owner).type, write.type);
  const graph = callGraph(mod, signatures, writesReference);
  const controls = mod.functions.map((fn) => inventory(fn.body, writesReference));
  const entries: (Argument[] | undefined)[] = signatures.map((sig) =>
    sig?.params.map((ty) => reference(ty)?.initial ?? empty),
  );
  const results = signatures.map((sig) => (sig?.results.length === 1 ? reference(sig.results[0])?.initial : undefined));
  const exitFloors = results.slice();
  const pending = new Set<number>();
  function strengthen(old: Proof, next: Proof): Proof {
    const nonNull = old.nonNull ?? next.nonNull;
    const type =
      next.type !== undefined && (old.type === undefined || subtype(next.type, old.type)) ? next.type : old.type;
    const global = old.global ?? next.global;
    let rejects = old.rejects;
    for (const excluded of next.rejects ?? []) rejects = addRejection(rejects, excluded);
    return nonNull === old.nonNull && type === old.type && global === old.global && rejects === old.rejects
      ? old
      : { nonNull, type, global, rejects };
  }
  function strengthenArgument(old: Argument, proof: Proof, fields?: Fields<Proof>): Argument {
    const updated = strengthen(old, proof);
    let next: Map<number, Field<Proof>> | undefined;
    if (fields)
      for (const [index, cell] of fields) {
        const current = old.fields?.get(index);
        const value = strengthen(current?.value ?? empty, cell.value);
        if (hasProof(value) && value !== current?.value)
          (next ??= new Map(old.fields)).set(index, { value, mutable: cell.mutable });
      }
    return next || updated !== old ? { ...updated, fields: next ?? old.fields } : old;
  }

  return {
    mod,
    definition,
    narrow,
    excludes,
    subtype,
    refined,
    globals,
    signatures,
    writesReference,
    canWrite,
    graph,
    controls,
    entries,
    results,
    exitFloors,
    pending,
    strengthen,
    strengthenArgument,
  };
}
type ReferenceAnalysis = ReturnType<typeof referenceAnalysis>;

function functionFacts(
  analysis: ReferenceAnalysis,
  fn: WasmFunction<NeutralInstr>,
  id: number,
  sig: FuncTypeDef,
  emit: boolean,
  redirects?: ReadonlyMap<Site, number>,
) {
  const { graph, controls, exitFloors, pending, strengthenArgument } = analysis;
  const { writes } = controls[id]!;
  const scanCalls = graph.functions[id]!;
  const floor = exitFloors[id];
  const collectResult = !emit && floor !== undefined && !!graph.callers[id]?.size;
  let returned: Proof | undefined;
  function result(value?: Proof) {
    if (!collectResult) return;
    const p = value ?? floor!;
    returned = returned ? common(returned, p) : p;
  }
  const localType = (i: number) => (i < sig.params.length ? sig.params[i] : fn.locals[i - sig.params.length]?.type);
  function local(s: State, i: number): Value | undefined {
    const old = s.locals.get(i);
    if (old) return old;
    const value = reference(localType(i));
    if (value) {
      value.local = i;
      s.locals.set(i, value);
    }
    return value;
  }
  function argumentsAt(site: Site | undefined, operands: readonly (Value | undefined)[], state: State) {
    if (!site || !operands.length) return;
    const params = graph.argumentTypes[site.target]!;
    // Do not seed an incoming call from its target's inferred entry.
    // Fields are read from the current state after evaluating all arguments.
    const proved: Argument[] = site.arguments?.slice() ?? params.map((type) => reference(type)?.initial ?? empty);
    let changed = false;
    const start = params.length - operands.length;
    for (let position = Math.max(0, start); position < params.length; position++) {
      const operand = operands[position - start];
      if (!operand || !reference(params[position])) continue;
      const old = proved[position]!;
      const row = state.fields.get(operand);
      const fields = row && new Map<number, Field<Proof>>();
      if (row && fields)
        for (const [index, cell] of row) fields.set(index, { value: fact(state, cell.value), mutable: cell.mutable });
      const next = strengthenArgument(old, fact(state, operand), fields);
      if (next !== old) {
        proved[position] = next;
        changed = true;
      }
    }
    if (changed) {
      site.arguments = proved;
      pending.add(site.target);
    }
  }
  function weakened(s: State, ops: NeutralInstr[]) {
    const out = fork(s);
    forgetMutable(out);
    for (const index of writes.get(ops)!) out.locals.delete(index);
    return out;
  }
  const producers = new WeakMap<Value, FieldRead>();
  const scratch: WasmFunction<NeutralInstr>["locals"] = [];
  function savedField(state: State, value: Value, type: ValType): number | undefined {
    const saved = value.local;
    if (
      saved !== undefined &&
      state.locals.get(saved) === value &&
      sameReferenceType(type, localType(saved)) &&
      (saved < sig.params.length || nullableReference(type))
    )
      return saved;
    const source = producers.get(value);
    if (!source || !sameReferenceType(type, source.type)) return;
    if (source.local !== undefined) return source.local;
    // Only patch a producer whose emission frame is still open. The field
    // token proves the same original access on every reachable incoming path.
    if (!source.frame.open || scratch.length >= MAX_FIELD_SCRATCH) return;
    const index = sig.params.length + fn.locals.length + scratch.length;
    scratch.push({ name: "field_cache", type });
    (source.frame.tees ??= new Map()).set(source.position, index);
    return (source.local = index);
  }

  return {
    analysis,
    emit,
    redirects,
    control: controls[id]!,
    scanCalls,
    result,
    localType,
    local,
    argumentsAt,
    weakened,
    producers,
    scratch,
    savedField,
    returned: () => returned,
  };
}
type FunctionFacts = ReturnType<typeof functionFacts>;

// Transfer a value-producing instruction or call. Branches and their label joins stay in scan.
function transferReference(
  ctx: FunctionFacts,
  ops: NeutralInstr[],
  i: number,
  input: State,
  top: Value | undefined,
  operands: (Value | undefined)[] | undefined,
  out: NeutralInstr[],
  frame: FieldReadFrame,
  at: Map<number, Site> | undefined | false,
) {
  const { mod, definition, narrow, globals, signatures, writesReference, canWrite, graph, results } = ctx.analysis;
  const { emit, redirects, result, localType, local, argumentsAt, producers, savedField } = ctx;
  let state: State | undefined = input;
  const op = ops[i]!;
  const previous = ops[i - 1];
  let output = op;
  let value: Value | undefined;
  let signatureEffect: OperandEffect | undefined;
  switch (op.op) {
    case "local.get":
      value = local(state, op.index);
      break;
    case "local.set":
    case "local.tee": {
      const type = reference(localType(op.index));
      value = type ? (top ?? type) : undefined;
      if (value) {
        value.local = op.index;
        state.locals.set(op.index, value);
      } else state.locals.delete(op.index);
      if (op.op === "local.set") value = undefined;
      break;
    }
    case "global.get": {
      const proof = globals[op.index];
      if (proof) value = newValue(proof);
      break;
    }
    case "object.null":
    case "value.null":
    case "function.null":
      value = newValue({ nonNull: false });
      break;
    case "record.new":
    case "sequence.new":
    case "sequence.new_fixed":
    case "sequence.new_default":
      value = newValue({ nonNull: true, type: op.type });
      if (operands && op.op === "record.new") {
        const type = definition(op.type);
        if (type?.kind === "struct") signatureEffect = [type.fields.length, 1];
      }
      break;
    case "integer.box":
      value = newValue({ nonNull: true, type: SMALL_INTEGER });
      break;
    case "function.value":
      value = newValue({ nonNull: true });
      break;
    case "object.as":
    case "object.non_null": {
      const old = top && fact(state, top);
      const proof = {
        ...old,
        nonNull: op.op === "object.as" && op.nullable ? old?.nonNull : true,
        type: op.op === "object.non_null" ? old?.type : narrow(old?.type, op.type),
      };
      value = top ?? newValue(proof);
      if (top) prove(state, top, proof);
      break;
    }
    case "record.get":
    case "sequence.length":
    case "integer.unbox": {
      const owner = top && fact(state, top);
      if (top && owner?.nonNull !== true) prove(state, top, { ...owner, nonNull: true });
      if (op.op === "record.get") {
        const type = definition(op.type);
        const field = type?.kind === "struct" ? type.fields[op.field] : undefined;
        value = reference(field?.type);
        if (top && value && field) {
          const cell = state.fields.get(top)?.get(op.field);
          if (cell) {
            value = cell.value;
            const saved = emit && owner?.nonNull === true ? savedField(state, value, field.type) : undefined;
            if (saved !== undefined) {
              if (referencePush(previous) && out.at(-1) === previous) out.pop();
              else out.push({ op: "drop" }); // Keep a call, cast or tee on the owner.
              output = { op: "local.get", index: saved };
            } else if (emit && nullableReference(field.type) && !producers.has(value)) {
              // The stored value can already be known on paths that
              // skip this read. Only a fresh field token may certify
              // the execution of this particular scratch producer.
              value = newValue(fact(state, value));
              rememberField(state, top, op.field, value, cell.mutable);
              producers.set(value, { frame, position: out.length, type: field.type });
            }
          } else if (
            rememberField(state, top, op.field, value, field.mutable !== false) &&
            emit &&
            nullableReference(field.type)
          )
            producers.set(value, { frame, position: out.length, type: field.type });
        }
      }
      break;
    }
    case "record.set":
    case "sequence.get":
    case "sequence.get_unsigned": {
      // Neither store operand is reconstructed from the current
      // local: evaluating the RHS can overwrite the receiver local.
      const receiver = operands?.at(-2);
      if (op.op === "record.set" && writesReference(op)) {
        const current = state;
        forgetMutable(current, (owner, slot) => canWrite(current, op, owner, slot));
        if (receiver && top) {
          const type = definition(op.type);
          const field = type?.kind === "struct" ? type.fields[op.field] : undefined;
          if (field?.mutable && reference(field.type)) rememberField(state, receiver, op.field, top, true);
        }
      }
      // Without a tracked operand, this old adjacent pattern suffices
      // only for non-nullness: the last push cannot reassign the owner.
      const source = ops[i - 2];
      const owner =
        receiver ??
        (simplePush(previous) && (source?.op === "local.get" || source?.op === "local.tee")
          ? local(state, source.index)
          : undefined);
      if (owner) prove(state, owner, { ...fact(state, owner), nonNull: true });
      if (op.op === "sequence.get") {
        const type = definition(op.type);
        if (type?.kind === "array") value = reference(type.element);
      }
      break;
    }
    case "call_indirect":
    case "function.call":
      forgetMutable(state);
      break;
    case "call":
    case "return_call": {
      const target = physicalFunctionIndex(mod, op.funcIdx);
      const site = at ? at.get(i) : undefined;
      if (site && redirects) {
        const variant = redirects.get(site);
        if (variant !== undefined) output = { ...op, funcIdx: variant };
      }
      if (operands) {
        if (!emit) argumentsAt(site, operands, state);
        const callee = signatures[target];
        if (callee) signatureEffect = [callee.params.length, callee.results.length];
      }
      const written = graph.structWrites[target];
      if (written === null) forgetMutable(state);
      else if (written) {
        const current = state;
        forgetMutable(current, (owner, slot) => {
          for (const write of written) if (canWrite(current, write, owner, slot)) return true;
          return false;
        });
      }
      const proof = results[target];
      if (op.op === "return_call") {
        result(proof);
        state = undefined;
      } else if (proof) value = newValue(proof);
      break;
    }
  }
  return { output, state, value, signatureEffect };
}

function referenceScanner(ctx: FunctionFacts) {
  const { writes, shared, escapes, returns, referenceStores } = ctx.control;
  const { excludes, subtype, refined, strengthen, globals } = ctx.analysis;
  const { emit, redirects, scanCalls, result, weakened } = ctx;
  const labels: Label[] = [];
  const label = (depth: number) => labels[labels.length - 1 - depth];
  function scan(
    ops: NeutralInstr[],
    input: State | undefined,
  ): { ops: NeutralInstr[]; state: State | undefined; last?: Value } {
    if (!input) return { ops, state: undefined };
    if (shared.has(ops) || labels.length > 96) {
      const state = weakened(input, ops);
      if (escapes.has(ops)) for (const target of labels) record(target, state);
      if (escapes.has(ops) || returns.has(ops)) result();
      return { ops, state };
    }
    let state: State | undefined = input;
    let last: Value | undefined;
    let beneath: Value | undefined;
    let condition: Condition | undefined;
    let dirty = false;
    const out: NeutralInstr[] = [];
    const frame: FieldReadFrame = { open: true };
    const at = (!emit || redirects) && scanCalls.sites.get(ops);
    const operands: (Value | undefined)[] | undefined = referenceStores.has(ops) || (!emit && at) ? [] : undefined;
    for (let i = 0; i < ops.length; i++) {
      if (!state) {
        if (emit) for (; i < ops.length; i++) out.push(ops[i]!);
        break;
      }
      const op = ops[i]!;
      const previous = ops[i - 1];
      // In non-store buffers, only argument analysis tracks the operand suffix.
      // Use the same local proof in both analysis and emission.
      const top = referenceStores.has(ops) && operands ? operands.at(-1) : last;
      let output = op;
      let value: Value | undefined;
      let nextCondition: Condition | undefined;
      let signatureEffect: OperandEffect | undefined;
      switch (op.op) {
        case "object.same": {
          // Only a plain RHS push leaves the prior top in second place.
          // In particular a call, tee or structured multi-result can never
          // create a penultimate operand witness in this one-value scan.
          if (!beneath || !last) break;
          const left = fact(state, beneath);
          const right = fact(state, last);
          const same = beneath === last || (left.global !== undefined && left.global === right.global);
          const different =
            (left.nonNull === true || right.nonNull === true) &&
            (left.nonNull === false ||
              right.nonNull === false ||
              excludes(left, right.type) ||
              excludes(right, left.type));
          if (!same && !different) break;
          nextCondition = { known: same };
          if (!emit || !referencePush(previous) || out.at(-1) !== previous) break;
          out.pop(); // The plain right-hand read and its result are dead.
          const producer = ops[i - 2];
          if (referencePush(producer) && out.at(-1) === producer) out.pop();
          else {
            const source = ops[i - 3];
            const nonNull = left.global !== undefined && globals[left.global]?.nonNull === true;
            // The right operand is already comparable, and we know the two
            // are identical. A nullable COMPARABLE_OBJECT cast is total;
            // a non-null guard still needs an independent non-null proof.
            const total =
              same &&
              ((producer?.op === "object.as" && producer.nullable && producer.type === COMPARABLE_OBJECT) ||
                (nonNull &&
                  (producer?.op === "object.non_null" ||
                    (producer?.op === "object.as" && !producer.nullable && producer.type === COMPARABLE_OBJECT))));
            if (total && out.at(-1) === producer && out.at(-2) === source && referencePush(source)) out.splice(-2);
            else out.push({ op: "drop" }); // Preserve a trap, store or call on the left.
          }
          output = { op: "i32.const", value: Number(same) };
          dirty = true;
          break;
        }
        case "object.is_null":
        case "object.is": {
          if (!last) break;
          const p = fact(state, last);
          const test = op.op === "object.is_null" ? "null" : op.nullable ? "nullable-type" : "type";
          const type = op.op === "object.is" ? op.type : undefined;
          const known =
            test === "null"
              ? p.nonNull === undefined
                ? undefined
                : !p.nonNull
              : p.nonNull === false
                ? test === "nullable-type"
                : subtype(p.type, type) && (test === "nullable-type" || p.nonNull === true)
                  ? true
                  : excludes(p, type) && (test === "type" || p.nonNull === true)
                    ? false
                    : undefined;
          nextCondition = { known, value: last, test, type };
          const producer = out.at(-1);
          if (
            emit &&
            known !== undefined &&
            (producer === previous || (previous?.op === "record.get" && producer?.op === "local.get")) &&
            (producer?.op === "local.get" || producer?.op === "local.tee" || producer?.op === "record.get")
          ) {
            // An unreplaced record.get must still consume its receiver and may trap.
            if (producer.op === "record.get") out.push({ op: "drop" });
            else {
              out.pop();
              if (producer.op === "local.tee") out.push({ ...producer, op: "local.set" });
            }
            output = { op: "i32.const", value: Number(known) };
            dirty = true;
          }
          break;
        }
        case "i32.const":
          nextCondition = { known: (op.value | 0) !== 0 };
          break;
        case "i32.eqz":
          if (condition)
            nextCondition = {
              ...condition,
              inverted: !condition.inverted,
              known: condition.known === undefined ? undefined : !condition.known,
            };
          break;
        case "if":
        case "block":
        case "loop": {
          const declared = op.blockType.kind === "val" ? reference(op.blockType.type) : undefined;
          const target: Label = op.op === "loop" ? { loop: true } : { floor: declared?.initial };
          // Merge fallthrough results and explicit label branches separately.
          // A loop's label is its header, so only normal fallthrough produces
          // the loop's result; backedges are already handled by weakened().
          const exit: Label = target.loop ? { floor: declared?.initial } : target;
          labels.push(target);
          if (op.op === "if") {
            const yes = scan(op.then, refined(state, condition, true));
            const noState = refined(state, condition, false);
            const no = op.else ? scan(op.else, noState) : { state: noState, ops: undefined, last: undefined };
            record(exit, yes.state, yes.last);
            record(exit, no.state, no.last);
            if (yes.ops !== op.then || no.ops !== op.else)
              output = { ...op, then: yes.ops, ...(no.ops && { else: no.ops }) };
          } else {
            const body = scan(op.body, op.op === "loop" ? weakened(state, op.body) : state);
            record(exit, body.state, body.last);
            if (body.ops !== op.body) output = { ...op, body: body.ops };
          }
          labels.pop();
          state = exit.incoming;
          if (declared) value = exit.result ? newValue(strengthen(declared.initial, exit.result)) : declared;
          break;
        }
        case "br_if":
        case "br_on_non_null": {
          const c: Condition | undefined =
            op.op === "br_if" ? condition : last && { value: last, test: "null", inverted: true };
          const target = label(op.depth);
          const taken = target?.loop ? undefined : refined(state, c, true);
          if (taken) {
            // br_on_non_null transfers the tested reference itself. For
            // br_if the condition was on top and the prior result is unknown.
            const payload = op.op === "br_on_non_null" ? last : undefined;
            if (target) record(target, taken, payload);
            else result(payload && fact(taken, payload));
          }
          state = refined(state, c, false);
          break;
        }
        case "br":
        case "br_table":
          for (const depth of op.op === "br" ? [op.depth] : [op.defaultDepth, ...op.targets]) {
            const target = label(depth);
            const payload = op.op === "br" ? last : undefined;
            if (target) record(target, state, payload);
            else result(payload && fact(state, payload));
          }
          state = undefined;
          break;
        case "try_table": {
          // Catchers can observe writes preceding a throw and try_table
          // can leave an enclosing block. Do not assume normal entry facts.
          forgetMutable(state);
          walkChildren(op, (child) => {
            for (const index of writes.get(child)!) state!.locals.delete(index);
            if (returns.has(child)) result();
          });
          result();
          for (const target of labels) record(target, state);
          break;
        }
        case "return":
          result(last && fact(state, last));
          state = undefined;
          break;
        case "function.tail_call":
          result();
          state = undefined;
          break;
        case "throw":
        case "rethrow":
        case "unreachable":
          state = undefined;
          break;

        default:
          ({ output, state, value, signatureEffect } = transferReference(
            ctx,
            ops,
            i,
            state,
            top,
            operands,
            out,
            frame,
            at,
          ));
          // A scan computes in variables of its own, which may hold a value of the caller before it.
          if (op.op === "sequence.scan") for (const index of writes.get(op.body)!) state?.locals.delete(index);
      }
      if (operands) {
        const effect = signatureEffect ?? operandEffect(op);
        if (!effect) {
          operands.length = 0;
          if (value) operands.push(value); // A known single result can start a new suffix.
        } else {
          const [pops, pushes] = effect;
          operands.length = Math.max(0, operands.length - pops);
          if (pushes === 1) operands.push(value);
          else if (pushes > 1) {
            for (let j = 0; j < Math.min(pushes, MAX_CALL_OPERANDS); j++) operands.push(undefined);
          }
          if (operands.length > MAX_CALL_OPERANDS) operands.splice(0, operands.length - MAX_CALL_OPERANDS);
        }
      }
      if (emit) out.push(output);
      dirty ||= output !== op;
      beneath = referencePush(op) ? last : undefined;
      last = value;
      condition = nextCondition;
    }
    frame.open = false;
    const tees = frame.tees;
    if (tees) {
      return {
        ops: out.flatMap((op, position) => {
          const index = tees.get(position);
          return index === undefined ? [op] : [op, { op: "local.tee", index }];
        }),
        state,
        last,
      };
    }
    return { ops: dirty ? out : ops, state, last };
  }

  return scan;
}

export function carryLocalReferenceFacts<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  specializeContexts = false,
): M {
  if (mod.imports.length) return mod;

  const analysis = referenceAnalysis(mod);
  const { signatures, graph, controls, entries, results, exitFloors, pending, strengthen, strengthenArgument } =
    analysis;
  function run(
    fn: WasmFunction<NeutralInstr>,
    id: number,
    sig: FuncTypeDef,
    emit: boolean,
    entry: readonly Argument[] = entries[id]!,
    redirects?: ReadonlyMap<Site, number>,
  ) {
    if (emit && !controls[id]!.optimize && !redirects) return fn;
    lastValue = 0;
    const ctx = functionFacts(analysis, fn, id, sig, emit, redirects);
    const { result, scratch } = ctx;
    const scan = referenceScanner(ctx);
    const state = initial();
    for (const [i, proof] of entry.entries())
      if (hasProof(proof) || proof.fields) {
        const owner = newValue(proof);
        owner.local = i;
        state.locals.set(i, owner);
        if (proof.fields) {
          const row = new Map<number, Field<Value>>();
          for (const [index, cell] of proof.fields)
            row.set(index, { value: newValue(cell.value), mutable: cell.mutable });
          state.fields.set(owner, row);
        }
      }
    const next = scan(fn.body, state);
    if (next.state) result(next.last && fact(next.state, next.last));

    const returned = ctx.returned();
    if (returned) {
      const old = results[id]!;
      const proof = strengthen(old, returned);
      if (proof !== old) {
        results[id] = proof;
        for (const caller of graph.callers[id]!) pending.add(caller);
      }
    }
    return next.ops === fn.body
      ? fn
      : { ...fn, body: next.ops, locals: scratch.length ? [...fn.locals, ...scratch] : fn.locals };
  }

  // Starting from declared types makes every improvement independently
  // valid. Cycles can carry a proof already established on all entries,
  // but cannot manufacture it. A budget stops propagation, not validity.
  const rounds = new Uint8Array(mod.functions.length);
  const useful = (id: number) =>
    graph.functions[id]!.analyzesArguments || (exitFloors[id] !== undefined && graph.callers[id]!.size > 0);
  for (const [id] of mod.functions.entries()) if (useful(id)) pending.add(id);
  while (pending.size) {
    const id = pending.values().next().value!;
    pending.delete(id);
    const sig = signatures[id];
    if (!sig || rounds[id]! >= 4) continue;
    rounds[id]!++;
    const incoming = graph.incoming[id]!;
    const parameters = graph.argumentTypes[id];
    if (incoming.length && parameters) {
      const row = entries[id]!;
      for (const [i, type] of parameters.entries()) {
        const floor = reference(type)?.initial;
        if (!floor) continue;
        let merged: Argument = incoming[0]!.arguments?.[i] ?? floor;
        for (let j = 1; j < incoming.length; j++) merged = commonArgument(merged, incoming[j]!.arguments?.[i] ?? floor);
        row[i] = strengthenArgument(row[i]!, merged, merged.fields);
      }
    }
    if (useful(id)) run(mod.functions[id]!, id, sig, false);
  }
  let changed = false;
  const functions = mod.functions.map((fn, id) => {
    const sig = signatures[id];
    const updated = sig ? run(fn, id, sig, true) : fn;
    changed ||= updated !== fn;
    return updated;
  });
  if (specializeContexts) {
    type Group = { id: number; entry: readonly Argument[]; sites: Site[]; baselineTests: number };
    const groups: Group[] = [];
    for (const [id, sites] of graph.incoming.entries()) {
      if (sites.length < 2 || !controls[id]!.optimize || signatures[id]!.params.length > 12) continue;
      const baseline = variantCost(functions[id]!);
      if (!baseline?.tests || !variantCost(mod.functions[id]!)) continue;
      const generic = contextKey(entries[id]!);
      const byProof = new Map<string, Group>();
      for (const site of sites) {
        if (!site.arguments || site.owner === id) continue;
        const key = contextKey(site.arguments);
        if (key === generic) continue;
        let group = byProof.get(key);
        if (!group) {
          group = { id, entry: site.arguments, sites: [], baselineTests: baseline.tests };
          byProof.set(key, group);
        }
        group.sites.push(site);
      }
      groups.push(
        ...[...byProof.values()].sort((a, b) => b.sites.length - a.sites.length).slice(0, MAX_CONTEXTS_PER_FUNCTION),
      );
    }
    type Variant = { group: Group; fn: WasmFunction<NeutralInstr>; size: number; tests: number; score: number };
    const candidates: Variant[] = [];
    const variantsByTarget = new Map<number, Variant[]>();
    for (const group of groups.sort((a, b) => b.sites.length - a.sites.length).slice(0, MAX_CONTEXT_TRIALS)) {
      // Trial bodies always retain their original outgoing calls. Recursive
      // dispatch continues through the generic ABI with its same tail calls.
      const fn = run(mod.functions[group.id]!, group.id, signatures[group.id]!, true, group.entry);
      const cost = variantCost(fn);
      if (!cost || cost.tests >= group.baselineTests) continue;
      const score = group.sites.length * (group.baselineTests - cost.tests);
      let peers = variantsByTarget.get(group.id);
      if (!peers) variantsByTarget.set(group.id, (peers = []));
      const matching = peers.find(
        (peer) =>
          peer.size === cost.size &&
          peer.tests === cost.tests &&
          sameVariantValue(peer.fn.locals, fn.locals) &&
          sameVariantValue(peer.fn.body, fn.body),
      );
      if (matching) {
        for (const site of group.sites) matching.group.sites.push(site);
        matching.score += score;
      } else {
        const candidate = { group, fn, ...cost, score };
        peers.push(candidate);
        candidates.push(candidate);
      }
    }
    const redirects = new Map<Site, number>();
    const callers = new Set<number>();
    const originalCount = functions.length;
    let remaining = MAX_CONTEXT_GROWTH;
    for (const { group, fn, size } of candidates.sort((a, b) => b.score - a.score || a.size - b.size)) {
      if (size > remaining) continue;
      if (functions.length - originalCount >= MAX_CONTEXT_VARIANTS) break;
      const index = functions.length;
      remaining -= size;
      for (const site of group.sites) {
        redirects.set(site, index);
        callers.add(site.owner);
      }
      functions.push({ ...fn, name: `__reference_context_${group.id}_${index}`, exported: false });
    }
    for (const id of callers)
      functions[id] = run(mod.functions[id]!, id, signatures[id]!, true, entries[id], redirects);
    changed ||= redirects.size > 0;
  }
  return changed ? { ...mod, functions } : mod;
}
