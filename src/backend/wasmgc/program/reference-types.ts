// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the types of a module say about references, and what a test or a call adds to a proof, for `local-reference-facts.ts`. */
import type { ValType } from "../../../wasm/model/instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import { ANY_OBJECT, COMPARABLE_OBJECT, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import { indexPhysicalTypes, isExtensible, supertypeOf } from "../../../wasm/physical/type-layout.js";
import {
  addRejection,
  type Argument,
  type Condition,
  empty,
  fact,
  type Field,
  type Fields,
  fork,
  hasProof,
  type Proof,
  prove,
  reference,
  type State,
} from "./reference-proofs.js";

const STRUCT_HEAP_TYPE = -21;
const ARRAY_HEAP_TYPE = -22;

export type ReferenceTypes = ReturnType<typeof referenceTypes>;

export function referenceTypes(definitions: readonly TypeDef[]) {
  const types = indexPhysicalTypes(definitions).entries;
  const definition = (index: number) => {
    const t = types[index]?.definition;
    return t?.kind === "sub" ? t.type : t;
  };
  // The issuer marks the primitive layout. Count wrapped definitions too.
  function booleanLayout() {
    let found: number | undefined;
    for (const { typeIndex, definition: raw } of types) {
      const t = definition(typeIndex);
      if (t?.kind !== "struct" || t.role !== "boolean") continue;
      const [bit] = t.fields;
      if (found !== undefined || isExtensible(raw) || t.fields.length !== 1 || bit?.type.kind !== "i32" || bit.mutable)
        return;
      found = typeIndex;
    }
    return found;
  }
  const parentOf = (type: number) => supertypeOf(types[type]?.definition);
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
  /** The field that a `record.get` or `record.set` names. */
  const fieldAt = (record: number, index: number) => {
    const type = definition(record);
    return type?.kind === "struct" ? type.fields[index] : undefined;
  };
  /** Whether a store into a field may be one of a reference. */
  const writesReference = (type: number, index: number) => {
    switch (fieldAt(type, index)?.type.kind) {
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
  return {
    booleanLayout,
    writesReference,
    definition,
    fieldAt,
    subtype,
    narrow,
    disjoint,
    excludes,
    refined,
    strengthen,
    strengthenArgument,
  };
}
