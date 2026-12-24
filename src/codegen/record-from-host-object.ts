// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#5243 / #5346) Rebuild a compiler-minted `__anon_*` record struct from a
 * HOST object, property by property.
 *
 * Split out of `type-coercion.ts` (#5346) — it is one self-contained recovery
 * terminal, not part of the coercion matrix, and the god-file it lived in is
 * over its LOC budget. The coercion the reference-field arm needs is injected
 * as `recoverRefField` rather than imported, so this module does not depend on
 * `type-coercion.ts` and the two do not form an import cycle.
 */

import type { Instr, StructTypeDef, ValType } from "../ir/types.js";
import type { CodegenContext, FunctionContext } from "./context/types.js";
import { allocLocal } from "./context/locals.js";
import { ensureLateImport, flushLateImportShifts } from "./expressions/late-imports.js";
import { prepareVecF64UndefElem, vecF64ElemFromExternInstrs } from "./array/vec-elem-fidelity.js";
import { anyValueElemFromExternInstrs } from "./anyvalue-elem-materialize.js";
import { mintDefinedFunc, pushDefinedFunc } from "./func-space.js";
import { stringConstantExternrefInstrs } from "./native-strings.js";
import { addStringConstantGlobal } from "./registry/imports.js";
import { addFuncType } from "./registry/types.js";

/** The `__unbox_number` boundary helper, named once (#2108 vocabulary gate). */
const UNBOX_NUMBER = "__unbox_number";

/** (#8932) The struct of an `interface` or object type alias of the program: data properties, as in an anonymous record. */
function isDeclaredRecord(ctx: CodegenContext, name: string | undefined, typeIdx: number): boolean {
  return name !== undefined && ctx.declaredRecordNames.has(name) && ctx.structMap.get(name) === typeIdx;
}

/**
 * (#5243) Named-property fields of a compiler-synthesized ANONYMOUS record
 * shape (`__anon_*`) — the struct type an object literal's inferred type
 * lowers to. Returns `null` for anything that is not such a shape, so the
 * record materializer below stays off every class instance, vec, tuple and
 * branded shape.
 *
 * The gate is deliberately narrow. A `__anon_*` type is a bag of data
 * properties the compiler minted from a literal's own keys, so reading those
 * keys back off a host object by NAME reconstructs the same value. A class
 * instance type, a subtype (whose `struct.new` would also need the
 * supertype's fields), or a shape carrying an erased type BRAND all carry
 * meaning that a property-by-property copy would fabricate rather than
 * recover — those keep the historical null.
 */
export function getAnonRecordFields(ctx: CodegenContext, typeIdx: number): { name: string; type: ValType }[] | null {
  const typeDef = ctx.mod.types[typeIdx];
  if (!typeDef || typeDef.kind !== "struct") return null;
  const sd = typeDef as StructTypeDef;
  const declared = isDeclaredRecord(ctx, sd.name, typeIdx);
  if (!declared && !sd.name?.startsWith("__anon_")) return null;
  if (!declared && sd.superTypeIdx !== undefined) return null;
  if (sd.fields.length === 0 || sd.fields.length > 32) return null;
  for (const field of sd.fields) {
    // Ordinary source property names only: no internal slots, no erased brands.
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(field.name)) return null;
    if (field.name.startsWith("__")) return null;
    if (/^_{1,2}[A-Za-z0-9_$]+Brand$/.test(field.name)) return null;
    switch (field.type.kind) {
      case "f64":
      case "i32":
      case "i64":
      case "externref":
      case "anyref":
      case "ref":
      case "ref_null":
        break;
      default:
        return null;
    }
  }
  return sd.fields.map((f) => ({ name: f.name, type: f.type }));
}

/** (#8932) Without a value for a field that cannot be null there is no record: leaves the enclosing `if` with null. */
function orNullRecord(fctx: FunctionContext, nullable: ValType, recordTypeIdx: number): Instr[] {
  const value = allocLocal(fctx, `__record_field_${fctx.locals.length}`, nullable);
  return [
    { op: "local.tee", index: value },
    { op: "ref.is_null" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "ref.null", typeIdx: recordTypeIdx },
        { op: "br", depth: 1 },
      ],
    },
    { op: "local.get", index: value },
    { op: "ref.as_non_null" },
  ];
}

/**
 * (#5346) Record types whose materializer is currently on the stack. Compile
 * time only, single-threaded, and always balanced by the `finally` in
 * {@link buildRecordFromExternref} — it exists solely to stop a cyclic record
 * shape from recursing forever while building its own field recovery.
 */
let materializingRecordTypes = new Set<number>();

/** Converts the externref on `fctx`'s stack to a reference field's type; see {@link buildRecordFromExternref}. */
type RefFieldRecovery = (fctx: FunctionContext, fieldType: ValType) => Instr[];

/**
 * (#8932) A record type that reaches itself (`interface Node { next: Node | null }`)
 * is rebuilt by a function of its own, which calls itself for the nested level.
 */
function recursiveRecordHelper(ctx: CodegenContext, recordTypeIdx: number, recover: RefFieldRecovery): number {
  const name = `__record_from_extern_${recordTypeIdx}`;
  const existing = ctx.funcMap.get(name);
  if (existing !== undefined) return existing;
  const param: ValType = { kind: "externref" };
  const result: ValType = { kind: "ref_null", typeIdx: recordTypeIdx };
  const typeIdx = addFuncType(ctx, [param], [result]);
  const funcIdx = mintDefinedFunc(ctx);
  ctx.funcMap.set(name, funcIdx);
  const helper: FunctionContext = {
    name,
    params: [{ name: "src", type: param }],
    locals: [],
    localMap: new Map(),
    returnType: result,
    body: [{ op: "local.get", index: 0 }],
    blockDepth: 0,
    breakStack: [],
    continueStack: [],
    labelMap: new Map(),
    savedBodies: [],
  };
  // Published before its body is emitted so a late import added on the way shifts this body's calls too.
  pushDefinedFunc(ctx, funcIdx, { name, typeIdx, locals: helper.locals, body: helper.body, exported: false });
  const outer = materializingRecordTypes;
  materializingRecordTypes = new Set();
  try {
    helper.body.push(...recover(helper, result));
  } finally {
    materializingRecordTypes = outer;
  }
  return ctx.funcMap.get(name) ?? funcIdx;
}

/**
 * (#5243) Build a `__anon_*` record struct from a HOST object by reading each
 * of its declared properties by name.
 *
 * WHY this exists. `coerceType`'s `externref → ref/ref_null` arm tests the
 * incoming value against the target struct and, when the test fails, used to
 * push `ref.null` — a silently wrong value that only surfaces much later, and
 * usually as somebody else's error. The path that reaches it in practice is an
 * object literal with a SPREAD (`{ ...date, days: n }`): a spread's shape is
 * not statically closed, so `objectLiteralSpreadTakesHostPath` builds it on the
 * host and hands back an `externref`, while the enclosing function's INFERRED
 * return/param type is the concrete `__anon_*` record. The two meet here, the
 * `ref.test` fails because a host object is not a WasmGC struct, and the
 * function returns null. In `@js-temporal/polyfill` that is exactly
 * `Wr(e) → { ...t.date, days: n }`, whose null then travels as the second
 * argument of `calendar.dateAdd(date, duration, options)` and detonates inside
 * the ISO calendar's destructuring parameter as
 * `Cannot destructure 'null' or 'undefined'` — every Temporal `add`/`subtract`.
 *
 * This is the SINGLE terminal of that `else` chain: when the shape or the host
 * imports do not qualify it returns the historical `ref.null` itself, rather
 * than making its one call site branch (which would grow `coerceType`).
 *
 * Semantics, stated because they are not free:
 *   * null / undefined / a non-object stay `ref.null` — `RequireObjectCoercible`
 *     must still throw in the callee's destructure guard, and fabricating a
 *     zero-filled record out of `undefined` would hide a real spec error.
 *   * the result is a COPY. Writes through the materialized struct do not
 *     reach the host object. That is a real difference from a same-rep value,
 *     and it is the same trade the vec (#2831) and tuple (#1161)
 *     materializers next door already make — against a null, which supports no
 *     read at all.
 */
export function buildRecordFromExternref(
  ctx: CodegenContext,
  fctx: FunctionContext,
  externLocal: number,
  recordTypeIdx: number,
  recoverRefField: RefFieldRecovery,
): Instr[] {
  const nullFallback: Instr[] = [{ op: "ref.null", typeIdx: recordTypeIdx }];
  const fields = getAnonRecordFields(ctx, recordTypeIdx);
  if (!fields) return nullFallback;
  // (#5346) A record whose own field type reaches back to it (`A.b: B`,
  // `B.a: A`) would recurse forever through the field recovery below.
  if (materializingRecordTypes.has(recordTypeIdx)) {
    if (ctx.indexSpaceFrozen) return nullFallback;
    const funcIdx = recursiveRecordHelper(ctx, recordTypeIdx, recoverRefField);
    return [
      { op: "local.get", index: externLocal },
      { op: "call", funcIdx },
    ];
  }

  const externref: ValType = { kind: "externref" };
  // A host-free target reads the properties through the NATIVE object runtime:
  // `ensureLateImport` binds `__extern_get` / `__unbox_number` to defined
  // Wasm helpers there (native-first semantic providers). It has no
  // `__extern_is_object`; its `__typeof_object` answers 1 for `null`, so the
  // object test below pairs it with an explicit null check.

  const isObjectName = "__typeof_object";
  ensureLateImport(ctx, "__extern_get", [externref, externref], [externref]);
  ensureLateImport(ctx, isObjectName, [externref], [{ kind: "i32" }]);
  ensureLateImport(ctx, UNBOX_NUMBER, [externref], [{ kind: "f64" }]);
  if (fields.some((field) => field.type.kind === "f64")) prepareVecF64UndefElem(ctx, { kind: "f64" });
  if (fields.some((field) => field.type.kind === "i64")) {
    ensureLateImport(ctx, "__to_bigint", [externref], [{ kind: "i64", bigint: true }]);
  }
  for (const field of fields) addStringConstantGlobal(ctx, field.name);
  flushLateImportShifts(ctx, fctx);

  if (fields.some((field) => field.type.kind === "i64") && !ctx.funcMap.has("__to_bigint")) return nullFallback;
  const getIdx = ctx.funcMap.get("__extern_get");
  const isObjectIdx = ctx.funcMap.get(isObjectName);
  const unboxIdx = ctx.funcMap.get(UNBOX_NUMBER);
  if (getIdx === undefined || isObjectIdx === undefined || unboxIdx === undefined) return nullFallback;

  const build: Instr[] = [];
  // (#5346 / #2182) `build` is a DETACHED instruction array: the late-import
  // shifter walks `fctx.body`, `savedBodies`, `funcStack` and `liveBodies`, and
  // a raw local like this one is in none of them. The reference-field recovery
  // below can mint a late import (the vec materializer's `__extern_length` /
  // `__array_from_iter`), which shifts every DEFINED function index — including
  // the `__extern_get` / `__unbox_number` calls already pushed here when the
  // module lowers those natively. Registering `build` for the duration makes
  // those pushed `call`s move with the shift.
  ctx.liveBodies.add(build);
  materializingRecordTypes.add(recordTypeIdx);
  // Re-read on every use rather than trusting the indices frozen above: the
  // recovery can mint a late import mid-loop. `liveBodies` repairs the calls
  // already pushed; the ones pushed AFTER that shift need the NEW index.
  const helperIdx = (name: string, frozen: number): number => ctx.funcMap.get(name) ?? frozen;
  try {
    for (const field of fields) {
      build.push({ op: "local.get", index: externLocal }, ...stringConstantExternrefInstrs(ctx, field.name), {
        op: "call",
        funcIdx: helperIdx("__extern_get", getIdx),
      });
      switch (field.type.kind) {
        case "f64":
          build.push(...vecF64ElemFromExternInstrs(ctx, fctx, helperIdx(UNBOX_NUMBER, unboxIdx)));
          break;
        case "i32":
          build.push({ op: "call", funcIdx: helperIdx(UNBOX_NUMBER, unboxIdx) }, { op: "i32.trunc_sat_f64_s" });
          break;
        case "externref":
          break;
        case "anyref":
          build.push({ op: "any.convert_extern" });
          break;
        case "i64":
          build.push({ op: "call", funcIdx: ctx.funcMap.get("__to_bigint")! });
          break;
        case "ref":
        case "ref_null": {
          // This used to be a BARE
          // `any.convert_extern; ref.cast_null`, described in the comment above
          // as "anything else lands as null on that ONE field". It does not:
          // `ref.cast null $T` traps unless the operand is null or already a
          // `$T`, and a property read off a HOST object never is — so the very
          // situation this materializer exists to recover from ended in
          // `RuntimeError: illegal cast` (prettier's `printDocToString`, whose
          // `Indent.queue` is an ordinary host array).
          //
          // `recoverRefField` routes the field through the SAME
          // `externref → ref_null` dispatch its enclosing value took to get
          // here: `ref.test` first, then a vec element-copy / tuple /
          // nested-record materialization, and only a genuine null when none of
          // those apply. Reusing that arm (rather than a local guarded cast) is
          // what makes `queue: []` arrive as an empty vec instead of a null
          // that detonates one frame later — the printer spins forever on the
          // null, so "no longer traps" would not have been enough.
          // A union field holds a tagged box, which classifies the value itself.
          const nullable: ValType = { kind: "ref_null", typeIdx: field.type.typeIdx };
          build.push(...(anyValueElemFromExternInstrs(ctx, fctx, nullable.typeIdx) ?? recoverRefField(fctx, nullable)));
          if (field.type.kind === "ref") build.push(...orNullRecord(fctx, nullable, recordTypeIdx));
          break;
        }
      }
    }
  } finally {
    materializingRecordTypes.delete(recordTypeIdx);
    ctx.liveBodies.delete(build);
  }
  build.push({ op: "struct.new", typeIdx: recordTypeIdx });

  const resultType: ValType = { kind: "ref_null", typeIdx: recordTypeIdx };
  // A declared type may name a class instance or another struct whose identity
  // the program relies on; only an open object (parsed JSON, a value from
  // JavaScript) is copied into it.
  const openObjectTypeIdx = ctx.objectRuntimeTypes?.objectTypeIdx;
  const declared = isDeclaredRecord(ctx, (ctx.mod.types[recordTypeIdx] as StructTypeDef).name, recordTypeIdx);
  if (declared && openObjectTypeIdx === undefined) return nullFallback;
  const isObjectTest: Instr[] = declared
    ? [
        { op: "local.get", index: externLocal },
        { op: "any.convert_extern" },
        { op: "ref.test", typeIdx: openObjectTypeIdx! },
      ]
    : [
        { op: "local.get", index: externLocal },
        { op: "ref.is_null" },
        { op: "i32.eqz" },
        { op: "local.get", index: externLocal },
        { op: "call", funcIdx: helperIdx(isObjectName, isObjectIdx) },
        { op: "i32.and" },
      ];
  return [
    ...isObjectTest,
    {
      op: "if",
      blockType: { kind: "val", type: resultType },
      then: build,
      else: nullFallback,
    },
  ];
}
