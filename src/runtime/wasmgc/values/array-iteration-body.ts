// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10062) Whether iterating a value is a walk over its indices: `for…of`, a spread or a pattern over an array whose
 * `@@iterator` and whose iterator's `next` are the realm's own. GetIterator finds that out by two property searches and
 * two comparisons of functions. Here the entries of those two properties are kept once they are found: a write changes
 * an entry in place and a delete marks it, so a look at the entry is as good as a search.
 */
import type { GlobalHandle, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { ensureBuiltinRealm } from "./builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import {
  asEq,
  globalGet,
  globalSet,
  i32Const,
  ifEmpty,
  localGet,
  localSet,
  localTee,
  objectIs,
  recordGet,
} from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { asOrdinaryObject, maskOwnDataEntryFlags } from "./ordinary-object-descriptor-common.js";

/** A property of a prototype of the realm that holds a function of the realm until the program changes it. */
export interface WatchedMethod {
  /** The global of the prototype, and the one of the function. */
  readonly prototype: number;
  readonly method: number;
  /** The property key, an externref. */
  readonly key: readonly NeutralInstr[];
  /** The global that keeps the property's entry, null until the first search. */
  readonly entry: GlobalHandle;
}

type Operands = Pick<BuiltinFunctionPrototypeOperands, "objectTypeIdx" | "entryTypeIdx" | "findOrdinary">;

const NO: NeutralInstr[] = [i32Const(0), { op: "return" }];
const refuseUnless = (test: readonly NeutralInstr[]): NeutralInstr[] => [...test, { op: "i32.eqz" }, ifEmpty(NO)];

/** Entry identity survives rehashing. A delete marks the old entry even on reinsertion. */
function liveDataEntry(
  d: Operands,
  kept: GlobalHandle,
  entry: number,
  find: readonly NeutralInstr[],
  miss: NeutralInstr[],
): NeutralInstr[] {
  return [
    globalGet(kept),
    localTee(entry),
    { op: "object.is_null" },
    ifEmpty([...find, localTee(entry), globalSet(kept), localGet(entry), { op: "object.is_null" }, ifEmpty(miss)]),
    ...maskOwnDataEntryFlags(d.entryTypeIdx, entry),
    ifEmpty(miss),
  ];
}

/** All callers read the same own key of this realm's Array constructor.
 * Keep the entry, never its value. A null result retries the normal Get. */
export function buildArrayTestRead(d: BuiltinFunctionPrototypeOperands, kept: GlobalHandle) {
  const miss: NeutralInstr[] = [{ op: "value.null" }, { op: "return" }];
  if (d.makesRealms) return { locals: [], body: miss };
  const entry = 2;
  const find: NeutralInstr[] = [localGet(0), localGet(1), { op: "call", funcIdx: d.findOwn }];
  return {
    locals: [{ name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } }] satisfies LocalDef[],
    body: [
      ...liveDataEntry(d, kept, entry, find, miss),
      localGet(entry),
      recordGet(d.entryTypeIdx, PROP_ENTRY_FIELD.value),
      { op: "value.from_object" },
    ] satisfies NeutralInstr[],
  };
}

function requireMethod(d: Operands, { prototype, method, key, entry: kept }: WatchedMethod, entry: number) {
  const find: NeutralInstr[] = [
    globalGet(prototype),
    ...asOrdinaryObject(d.objectTypeIdx),
    ...key,
    { op: "call", funcIdx: d.findOrdinary },
  ];
  return [
    ...liveDataEntry(d, kept, entry, find, NO),
    ...refuseUnless([
      localGet(entry),
      recordGet(d.entryTypeIdx, PROP_ENTRY_FIELD.value),
      { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
      globalGet(method),
      { op: "object.same" },
    ]),
  ] satisfies NeutralInstr[];
}

/**
 * `js.object.keeps-array-iterator() -> i32`: 1 while the realm's `methods`, which iterate its arrays, are in place. 0
 * says nothing.
 */
export function buildArrayMethodsTest(
  d: Operands & Pick<BuiltinFunctionPrototypeOperands, "state" | "initializer">,
  methods: readonly WatchedMethod[],
): { readonly locals: LocalDef[]; readonly body: NeutralInstr[] } {
  return {
    locals: [{ name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } }],
    // Nothing says that the realm has been initialized, as an array does.
    body: [...ensureBuiltinRealm(d), ...methods.flatMap((method) => requireMethod(d, method, 0)), i32Const(1)],
  };
}

/**
 * `js.object.iterates-by-indices(value: externref) -> i32`: 1 for an array of this realm that inherits from
 * `arrayPrototype` and whose own table holds only its `length`, which nothing can delete, while the realm's `methods` are
 * in place. 0 says nothing.
 */
export function buildArrayIterationTest(
  d: Operands,
  arrayTypeIdx: TypeHandle,
  arrayPrototype: number,
  methods: readonly WatchedMethod[],
): { readonly locals: LocalDef[]; readonly body: NeutralInstr[] } {
  const [value, array, entry] = [0, 1, 2];
  const field = (index: number): NeutralInstr[] => [localGet(array), recordGet(arrayTypeIdx, index)];
  return {
    locals: [
      { name: "array", type: { kind: "ref_null", typeIdx: arrayTypeIdx } },
      { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
    ],
    body: [
      ...refuseUnless([localGet(value), { op: "value.to_object" }, objectIs(arrayTypeIdx)]),
      localGet(value),
      ...asOrdinaryObject(arrayTypeIdx),
      localSet(array),
      ...refuseUnless([...field(OBJECT_FIELD.count), i32Const(1), { op: "i32.eq" }]),
      ...refuseUnless([...field(OBJECT_FIELD.proto), ...asEq(globalGet(arrayPrototype)), { op: "object.same" }]),
      ...methods.flatMap((method) => requireMethod(d, method, entry)),
      i32Const(1),
    ],
  };
}
