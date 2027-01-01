// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) The declared types of a neutral program as the linear backend sees them: which core Wasm type carries a
// reference, which `JSValue` tag a record has, and the number that tells its type at run time.
//
// A reference that can hold any JavaScript value or object is a NaN-boxed QuickJS `JSValue` in an i64. So is a
// reference to a string of unknown form, because only the tag tells a rope from a flat string. (#8427) A number and a
// Boolean have no record: the `JSValue` is all there is. A reference to a record or sequence of one other type is its
// address in an i32, and a function is its slot in the function table. (#8647) In a closed module the tag of a boxed
// reference is the number of the object's type.

import { constant } from "../../wasm/model/constants.js";
import type { Instr, ValType } from "../../wasm/model/instructions.js";
import type { ArrayTypeDef, FuncTypeDef, StructTypeDef, TypeDef } from "../../wasm/model/module-records.js";
import { isPacked, isScalar } from "../../wasm/physical/numeric-signatures.js";
import { NO_OBJECT } from "../../wasm/model/neutral-instructions.js";
import { IDENTITY_HASH, type RecordRole } from "../../wasm/model/record-roles.js";
import { canonicalTypes } from "../../wasm/physical/canonical-types.js";
import { indexPhysicalTypes, isExtensible } from "../../wasm/physical/type-layout.js";
import { JS_TAG } from "../../shared/contracts/quickjs-layout.js";
import { I32, I64 } from "./emit.js";
import { ROOM, roomFor } from "./library-part.js";
import { type Interval, type Primitive, PRIVATE_ENCODING, PUBLIC_ENCODING, type ValueEncoding } from "./value-code.js";

type Definition = FuncTypeDef | StructTypeDef | ArrayTypeDef;

/** Whether a declared type says that its values are never null. */
export const isNeverNull = (type: ValType): boolean => type.kind === "ref" || type.kind === "ref_extern";
/** The type of a variable: it starts as null whatever its declaration says. */
export const withNull = (type: ValType): ValType =>
  type.kind === "ref" ? { ...type, kind: "ref_null" } : type.kind === "ref_extern" ? { kind: "externref" } : type;
export const withoutNull = (type: ValType): ValType => (type.kind === "ref_null" ? { ...type, kind: "ref" } : type);

export class DeclaredTypes {
  readonly #definitions: readonly Definition[];
  readonly #objects: readonly number[];
  readonly #parents: readonly (number | undefined)[];
  /** Two declarations of one structure and role are one type and share a canonical number. */
  readonly #canonical: readonly number[];
  /**
   * By canonical number: preorder numbers over the subtype forest. A type and its subtypes are one interval. The
   * numbers begin behind the public tags, so that a number can be a tag as it is. No type has the numbers of a room.
   */
  readonly #ranges: Interval[] = [];

  readonly #identities = new Map<number, number>();
  readonly encoding: ValueEncoding;

  /**
   * `closed`: no reference leaves the module or enters it, so its values need not be a host's. The first `ofLibrary`
   * types are those of the library the program is on.
   */
  constructor(types: readonly TypeDef[], closed: boolean, ofLibrary: number) {
    const flat = indexPhysicalTypes(types).entries.map((entry) => entry.definition);
    this.#definitions = flat.map((d) => (d.kind === "sub" ? d.type : d));
    this.#objects = [...this.#definitions.keys()].filter((type) => this.definition(type).kind !== "func");
    this.#parents = flat.map((d) => {
      const parent = d.kind === "sub" ? d.superType : d.kind === "struct" ? d.superTypeIdx : undefined;
      return parent === null || parent === -1 ? undefined : parent;
    });
    const roles = this.#definitions.flatMap((_, type) => {
      const role = this.role(type);
      return role ? [[type, role] as const] : [];
    });
    this.#canonical = canonicalTypes(types, new Map(), { id: 0 }, new Map(roles));
    const open = new Set(flat.flatMap((d, type) => (isExtensible(d) ? [this.#canonical[type]!] : [])));
    this.#number(open, new Set(this.#canonical.slice(0, ofLibrary)));
    const subtype = this.#definitions.findIndex((d, type) => d.kind === "func" && this.#parents[type] !== undefined);
    if (subtype >= 0) fail(`function type ${subtype} has a supertype`);
    this.encoding = this.#encoding(closed);
    // Canonical types ignore field names. Every alias must agree on the same slot.
    if (this.encoding === PRIVATE_ENCODING) {
      for (const type of this.objects()) {
        const d = this.definition(type);
        if (d.kind !== "struct" || d.role !== "js-object" || this.parent(type) !== undefined) continue;
        const id = this.#canonical[type]!;
        const index = d.fields.findIndex((f) => f.name === IDENTITY_HASH && f.mutable && f.type.kind === "eqref");
        this.#identities.set(id, (this.#identities.get(id) ?? index) === index ? index : -1);
      }
    }
  }

  /**
   * The types of a `library` have the same numbers in every program: behind the subtypes that an `open` one has in the
   * library is room for those of the program.
   */
  #number(open: ReadonlySet<number>, library: ReadonlySet<number>): void {
    const children = new Map<number, Set<number>>();
    const roots = new Set<number>();
    this.#canonical.forEach((id, type) => {
      const parent = this.#parents[type];
      children.set(id, children.get(id) ?? new Set());
      (parent === undefined ? roots : children.get(this.#canonical[parent]!)!).add(id);
    });
    let next: number = JS_TAG.FLOAT64;
    const visit = (id: number): void => {
      const first = next++;
      const subtypes = [...children.get(id)!];
      if (library.has(id) && open.has(id)) {
        subtypes.filter((subtype) => library.has(subtype)).forEach(visit);
        const room = next;
        subtypes.filter((subtype) => !library.has(subtype)).forEach(visit);
        next = room + roomFor(next - room, ROOM.types);
      } else subtypes.forEach(visit);
      this.#ranges[id] = { first, last: next - 1 };
    };
    // The types of the library come first in the program, so its roots do here.
    roots.forEach(visit);
  }

  /** Widening a reference must preserve its tag even when the module uses the public encoding. */
  #encoding(closed: boolean): ValueEncoding {
    let privateTags = closed;
    for (const type of this.objects()) {
      if (this.range(type).last >= JS_TAG.FLOAT64 + PRIVATE_ENCODING.recordTags) privateTags = false;
      const parent = this.parent(type);
      if (parent === undefined) continue;
      const tag = this.#publicTag(type);
      const base = this.#publicTag(parent);
      if (tag === JS_TAG.OBJECT || base === JS_TAG.OBJECT) {
        if (tag !== base || this.primitive(type) || this.role(type) === "string")
          fail(`incompatible JavaScript object family at type ${type}`);
      }
      // A reference to a string of unknown form is a whole JSValue. Its forms have their own tags.
      if (this.role(parent) === "string") {
        if (!this.role(type)) fail(`string type ${type} has no role`);
      } else if (tag !== base) privateTags = false;
    }
    return privateTags ? PRIVATE_ENCODING : PUBLIC_ENCODING;
  }

  /** A closed program can store the whole encoded value of this field in one word. */
  identityField(type: number): number | undefined {
    return this.#identities.get(this.#canonical[type]!);
  }
  /** Every record and sequence type. */
  objects(): readonly number[] {
    return this.#objects;
  }
  /** One type for each number that a block can have. */
  byNumber(): ReadonlyMap<number, number> {
    return new Map(this.objects().map((type) => [this.range(type).first, type]));
  }
  definition(type: number): Definition {
    return this.#definitions[type]!;
  }
  record(type: number): StructTypeDef {
    const d = this.definition(type);
    return d.kind === "struct" ? d : fail(`type ${type} is not a record`);
  }
  sequence(type: number): ArrayTypeDef {
    const d = this.definition(type);
    return d.kind === "array" ? d : fail(`type ${type} is not a sequence`);
  }
  /** What an element of the sequence is where nothing says so: null or zero. */
  defaultElement(type: number): ValType {
    const { element } = this.sequence(type);
    return isNeverNull(element)
      ? fail(`the elements of sequence ${type} are never null, so none is the default`)
      : element;
  }
  /** Negative types name no declaration. */
  isFunction(type: number): boolean {
    return type >= 0 && this.definition(type).kind === "func";
  }
  signature(type: number): FuncTypeDef {
    const d = this.definition(type);
    return d.kind === "func" ? d : fail(`type ${type} is not a function type`);
  }
  parent(type: number): number | undefined {
    return this.#parents[type];
  }
  role(type: number): RecordRole | undefined {
    const d = this.definition(type);
    return d.kind === "func" ? undefined : d.role;
  }
  primitive(type: number): Primitive | undefined {
    const role = this.role(type);
    return role === "number" || role === "boolean" ? role : undefined;
  }

  /** What the code of a library with so many types asks about them where the rest of the program decides. */
  answers(count: number): readonly unknown[] {
    return [
      this.encoding === PRIVATE_ENCODING,
      Array.from({ length: count }, (_, type) => [this.range(type), this.identityField(type)]),
    ];
  }
  /** The numbers of `type` and its subtypes; `type` itself has the first. */
  range(type: number): Interval {
    return this.#ranges[this.#canonical[type]!]!;
  }
  isSubtype(type: number, of: number): boolean {
    const { first } = this.range(type);
    const outer = this.range(of);
    return first >= outer.first && first <= outer.last;
  }

  /** The `JS_TAG_*` of a boxed reference to `type`, which its nearest ancestor with a role gives it. */
  #publicTag(type: number): number {
    for (let at: number | undefined = type; at !== undefined; at = this.parent(at)) {
      const role = this.role(at);
      if (role === "js-object") return JS_TAG.OBJECT;
      if (role === "flat-string") return JS_TAG.STRING;
      if (role === "string-rope") return JS_TAG.STRING_ROPE;
      if (role === "undefined") return JS_TAG.UNDEFINED;
    }
    return JS_TAG.MODULE;
  }

  /** The tags a boxed reference to a `type` can have; an object of just that type has the first. */
  tags(type: number): Interval {
    if (this.role(type) === "string") return { first: JS_TAG.STRING, last: JS_TAG.STRING_ROPE };
    const tag = this.#publicTag(type);
    if (this.encoding.recordTags && (tag === JS_TAG.MODULE || tag === JS_TAG.OBJECT)) return this.range(type);
    return { first: tag, last: tag };
  }

  /** Null, or zero for a number. */
  zero(type: ValType): number | bigint {
    if (this.isValue(type)) return this.encoding.nil;
    return type.kind === "i64" ? 0n : 0;
  }
  /** `[] -> [reference]`: null of `type`. */
  null(type: ValType): Instr {
    return constant({ type, value: this.zero(type) });
  }
  /** Whether a value of `type` is a whole `JSValue`. */
  isValue(type: ValType): boolean {
    if (type.kind !== "ref" && type.kind !== "ref_null")
      return type.kind === "anyref" || type.kind === "eqref" || type.kind === "externref" || type.kind === "ref_extern";
    if (type.typeIdx < 0) return type.typeIdx !== NO_OBJECT;
    return this.role(type.typeIdx) === "string" || this.primitive(type.typeIdx) !== undefined;
  }
  /** Whether a value of `type` can be the address of an object. */
  isReference(type: ValType): boolean {
    if (type.kind !== "ref" && type.kind !== "ref_null") return this.isValue(type);
    if (type.typeIdx < 0) return true;
    return this.primitive(type.typeIdx) === undefined && this.definition(type.typeIdx).kind !== "func";
  }
  /** Whether a function of `type` can return the address of an object. */
  returnsReference(type: number): boolean {
    return this.signature(type).results.some((result) => this.isReference(result));
  }
  /** The core Wasm type of a local, global, parameter or result of `type`. */
  carrier(type: ValType): ValType {
    if (isScalar(type) || type.kind === "v128") return type;
    if (isPacked(type)) return fail(`a value of type ${type.kind} is not supported`);
    return this.isValue(type) ? I64 : I32;
  }
}

function fail(detail: string): never {
  throw new Error(`linear backend: ${detail}`);
}
