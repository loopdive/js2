// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What `local-reference-facts.ts` knows about references at one point of a function, and how two ways meet. */
import type { ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT } from "../../../wasm/model/neutral-instructions.js";
import { ForkingMap } from "../../../wasm/model/forking-map.js";

export type Proof = {
  readonly nonNull?: boolean;
  readonly type?: number;
  readonly rejects?: readonly number[];
  readonly global?: number;
};
// The same token denotes the same evaluated reference, even after another
// local is reassigned. Refinements belong to the path, not to the token.
export type Value = { readonly id: number; readonly initial: Proof; local?: number };

export type Field<T> = { readonly value: T; readonly mutable: boolean };
export type Fields<T> = ReadonlyMap<number, Field<T>>;
/**
 * What holds at one point of a path; every branch forks it (#9288). `locals` go by index. `proofs` go by the id of the
 * value and stay when no local holds it any more.
 */
export type State = { locals: ForkingMap<Value>; proofs: ForkingMap<Proof>; fields: Map<Value, Fields<Value>> };
export type Argument = Proof & { readonly fields?: Fields<Proof> };
export type Label = { loop?: true; incoming?: State; floor?: Proof; result?: Proof };
export type Condition = {
  readonly known?: boolean;
  readonly value?: Value;
  readonly test?: "null" | "type" | "nullable-type";
  readonly type?: number;
  readonly inverted?: boolean;
};

export const empty: Proof = {};
/** Counts the values of one function: small ids keep the map of proofs flat. */
let lastValue = 0;
export const newValue = (proof: Proof): Value => ({ id: ++lastValue, initial: proof });
/** The state before a function, whose values are counted from one. */
export function initial(): State {
  lastValue = 0;
  return { locals: ForkingMap.empty(), proofs: ForkingMap.empty(), fields: new Map() };
}
export const fork = (s: State): State => ({
  locals: s.locals.fork(),
  proofs: s.proofs.fork(),
  fields: new Map(s.fields),
});
export const fact = (s: State, value: Value): Proof => s.proofs.get(value.id) ?? value.initial;
export const prove = (s: State, value: Value, proof: Proof) => s.proofs.set(value.id, proof);
const MAX_REJECTED_TYPES = 8;
export function addRejection(old: Proof["rejects"], type: number): Proof["rejects"] {
  return old?.includes(type) || (old?.length ?? 0) >= MAX_REJECTED_TYPES ? old : [...(old ?? []), type];
}
function commonRejections(a: Proof["rejects"], b: Proof["rejects"]): Proof["rejects"] {
  if (!a || !b || a === b) return a === b ? a : undefined;
  const shared = a.filter((type) => b.includes(type));
  return shared.length ? shared : undefined;
}
export const common = (a: Proof, b: Proof): Proof => ({
  nonNull: a.nonNull === b.nonNull ? a.nonNull : undefined,
  type: a.type === b.type ? a.type : undefined,
  rejects: commonRejections(a.rejects, b.rejects),
  global: a.global === b.global ? a.global : undefined,
});
export const hasProof = (p: Proof) =>
  p.nonNull !== undefined || p.type !== undefined || p.rejects !== undefined || p.global !== undefined;

// Loaded locals keep their own facts when the cell is overwritten.
export function forgetMutable(s: State, mayWrite?: (owner: Value, slot: number) => boolean) {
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
export function commonArgument(a: Argument, b: Argument): Argument {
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

export function record(label: Label, s: State | undefined, value?: Value) {
  if (!s || label.loop) return;
  label.incoming = join(label.incoming, fork(s));
  if (label.floor) {
    const proof = value ? fact(s, value) : label.floor;
    label.result = label.result ? common(label.result, proof) : proof;
  }
}

export function reference(type: ValType | undefined): Value | undefined {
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

export const nullableReference = (type: ValType) => type.kind !== "ref" && type.kind !== "ref_extern";

export function sameReferenceType(a: ValType, b: ValType | undefined): boolean {
  return (
    a.kind === b?.kind && ((a.kind !== "ref" && a.kind !== "ref_null") || ("typeIdx" in b && a.typeIdx === b.typeIdx))
  );
}

export function rememberField(s: State, owner: Value, index: number, value: Value, mutable: boolean) {
  const row = s.fields.get(owner);
  // Bound copying on large straight-line generated functions.
  if (row ? row.size >= 16 && !row.has(index) : s.fields.size >= 64) return false;
  s.fields.set(owner, new Map(row).set(index, { value, mutable }));
  return true;
}
