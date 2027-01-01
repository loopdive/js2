// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7557) The realm's built-in caller on the runtime side. A built-in function the dispatcher reaches (a closure-root
 * callee that no source closure's arm matched) is run by the program: module-init installs one caller closure
 * (`__builtin_caller`, `src/ir/realm/realm-builtin-caller.ts`), and the dispatcher's built-in arm calls it through method 3
 * with the built-in, the call's `this` and an argument vector of the call's arguments. The caller reads them back
 * (`argument`, `argument-count`). Before the install, or where the program installs none, the arm is the run-time
 * abort it always was. (#7560) The caller's rungs call through `apply-arguments` (a dispatcher over an argument vector,
 * `closure-vector-apply-body.ts`), build vectors (`arguments`), make and read bound functions (`bind`, `bound`) and
 * read an array-like's elements into a vector (`argument-list`, whose loop calls the caller back for each element but a dense array's).
 */
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { StructTypeDef } from "../../../wasm/model/module-records.js";
import type { ArgumentVectorLayout } from "./argument-vector-bodies.js";
import { CLOSURE_CAPTURE_FIELD_BASE, createSignatureWrapperShape } from "./closure-layouts.js";
import { denseArrayField, type DenseArrayTypes, denseLocals, requireDense } from "./dense-array-bodies.js";

type Definition = { readonly locals: LocalDef[]; readonly body: NeutralInstr[] };

/** The installed caller (`global`) and the dispatcher method of the caller's arity that calls it. */
export interface BuiltinCallerArm {
  readonly global: number;
  readonly method: FuncHandle;
  readonly vector: ArgumentVectorLayout;
}

const vectorOf = (vector: ArgumentVectorLayout, local: number): NeutralInstr[] => [
  { op: "local.get", index: local },
  { op: "value.to_object" },
  { op: "object.as", type: vector.objVecTypeIdx },
];

/** `install(caller)`: the caller closure into its global. */
export function buildInstallBuiltinCallerDefinition(global: number): Definition {
  return {
    locals: [],
    body: [
      { op: "local.get", index: 0 },
      { op: "global.set", index: global },
    ],
  };
}

/** `argument(vector, index) -> value`: the vector's element `index`, `undefined` past its end. */
export function buildBuiltinArgumentDefinition(vector: ArgumentVectorLayout, undefinedGlobal: number): Definition {
  const index = 2;
  return {
    locals: [{ name: "index", type: { kind: "i32" } }],
    body: [
      { op: "local.get", index: 1 },
      { op: "i32.trunc_sat_f64_u" },
      { op: "local.set", index },
      { op: "local.get", index },
      ...vectorOf(vector, 0),
      { op: "record.get", type: vector.objVecTypeIdx, field: 0 },
      { op: "i32.lt_u" },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "externref" } },
        then: [
          ...vectorOf(vector, 0),
          { op: "record.get", type: vector.objVecTypeIdx, field: 1 },
          { op: "local.get", index },
          { op: "sequence.get", type: vector.objVecArrTypeIdx },
        ],
        else: [{ op: "global.get", index: undefinedGlobal }, { op: "value.from_object" }],
      },
    ],
  };
}

/** `argument-count(vector) -> f64`: the vector's length. */
export function buildBuiltinArgumentCountDefinition(vector: ArgumentVectorLayout): Definition {
  return {
    locals: [],
    body: [
      ...vectorOf(vector, 0),
      { op: "record.get", type: vector.objVecTypeIdx, field: 0 },
      { op: "f64.convert_i32_u" },
    ],
  };
}

/** A complete, read-only argument list. Only resizable vectors need spare capacity for push. */
export function fixedArgumentVector(
  vector: ArgumentVectorLayout,
  elements: readonly (readonly NeutralInstr[])[],
): NeutralInstr[] {
  return [
    { op: "i32.const", value: elements.length },
    ...elements.flat(),
    { op: "sequence.new_fixed", type: vector.objVecArrTypeIdx, length: elements.length },
    { op: "record.new", type: vector.objVecTypeIdx },
  ];
}

/** The installed caller takes its argument vector as an externref. */
export function buildArgumentVector(vector: ArgumentVectorLayout, elements: readonly NeutralInstr[][]): NeutralInstr[] {
  return [...fixedArgumentVector(vector, elements), { op: "value.from_object" }];
}

/** What the installed caller is called with: the call's `this` and its argument vector, each an externref. */
export interface BuiltinCallSite {
  readonly receiver: NeutralInstr[];
  readonly vector: NeutralInstr[];
  readonly undefinedGlobal: number;
}

/** The installed caller's call (method 3, its own `this` undefined) with `callee` and the site's operands. */
const callerCall = (arm: BuiltinCallerArm, callee: NeutralInstr, site: BuiltinCallSite): NeutralInstr[] => [
  { op: "global.get", index: site.undefinedGlobal },
  { op: "value.from_object" },
  { op: "global.get", index: arm.global },
  callee,
  ...site.receiver,
  ...site.vector,
  { op: "call", funcIdx: arm.method },
];

/**
 * Where the closure-root callee in `callee` meets an installed caller: the caller's call with the callee and the
 * site's operands, as an externref; `otherwise` (the arm before the caller) where none is installed.
 */
export function buildBuiltinCallerCall(
  arm: BuiltinCallerArm,
  site: BuiltinCallSite,
  callee: number,
  otherwise: NeutralInstr[],
): NeutralInstr[] {
  return [
    { op: "global.get", index: arm.global },
    { op: "object.is_null" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: otherwise,
      else: callerCall(arm, { op: "local.get", index: callee }, site),
    },
  ];
}

/** `count` elements of the array in `source` from `from` into the array in `target` at `at`. */
const copy = (
  vector: ArgumentVectorLayout,
  target: number,
  at: NeutralInstr[],
  source: number,
  from: NeutralInstr[],
  count: NeutralInstr[],
) =>
  [
    { op: "local.get", index: target },
    ...at,
    { op: "local.get", index: source },
    ...from,
    ...count,
    { op: "sequence.copy", to: vector.objVecArrTypeIdx, from: vector.objVecArrTypeIdx },
  ] satisfies NeutralInstr[];

/** Copies the first `length` elements of the array-like in local 0 to `data` where it is a dense array that has them. */
function copyDenseElements(
  vector: ArgumentVectorLayout,
  d: DenseArrayTypes,
  { length, data, index }: Record<"length" | "data" | "index", number>,
  firstLocal: number,
): Definition {
  const { at, locals } = denseLocals(d, firstLocal);
  const get = (local: number): PlainInstr => ({ op: "local.get", index: local });
  const start: NeutralInstr[] = [{ op: "i32.const", value: 0 }];
  return {
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...requireDense(d, [get(0), { op: "value.to_object" }], at),
          get(length),
          get(at.array),
          denseArrayField(d, "size"),
          { op: "i32.gt_u" },
          { op: "br_if", depth: 0 },
          ...copy(vector, data, start, at.elements, start, [get(length)]),
          get(length),
          { op: "local.set", index },
        ],
      },
    ],
  };
}

/**
 * (#7560) `argument-list(object, count) -> vector`: CreateListFromArrayLike's list (§7.3.19 step 6) of `count`
 * elements of `object`, in index order. Each element is the caller's answer for a null callee, `object` as `this` and
 * a one-element vector of the index: Get(object, ToString(index)), which only the program can run (a getter, the
 * key's string). The callee is null only here: the dispatcher hands the caller closures. (#10021) A dense array
 * (`arrays`) gives its elements itself, in one copy: no program code runs for them.
 */
export function buildArgumentListDefinition(
  arm: BuiltinCallerArm,
  boxNumber: FuncHandle,
  undefinedGlobal: number,
  arrays: DenseArrayTypes | undefined,
): Definition {
  const [length, data, index] = [2, 3, 4];
  const dense = arrays && copyDenseElements(arm.vector, arrays, { length, data, index }, 5);
  const get = (local: number): PlainInstr => ({ op: "local.get", index: local });
  const element = callerCall(
    arm,
    { op: "value.null" },
    {
      receiver: [get(0)],
      vector: buildArgumentVector(arm.vector, [
        [get(index), { op: "f64.convert_i32_u" }, { op: "call", funcIdx: boxNumber }],
      ]),
      undefinedGlobal,
    },
  );
  return {
    locals: [
      { name: "length", type: { kind: "i32" } },
      { name: "data", type: { kind: "ref_null", typeIdx: arm.vector.objVecArrTypeIdx } },
      { name: "index", type: { kind: "i32" } },
      ...(dense?.locals ?? []),
    ],
    body: [
      get(1),
      { op: "i32.trunc_sat_f64_u" },
      { op: "local.tee", index: length },
      { op: "sequence.new_default", type: arm.vector.objVecArrTypeIdx },
      { op: "local.set", index: data },
      ...(dense?.body ?? []),
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          {
            op: "loop",
            blockType: { kind: "empty" },
            body: [
              get(index),
              get(length),
              { op: "i32.ge_u" },
              { op: "br_if", depth: 1 },
              get(data),
              get(index),
              ...element,
              { op: "sequence.set", type: arm.vector.objVecArrTypeIdx },
              get(index),
              { op: "i32.const", value: 1 },
              { op: "i32.add" },
              { op: "local.set", index },
              { op: "br", depth: 0 },
            ],
          },
        ],
      },
      get(length),
      get(data),
      { op: "object.non_null" },
      { op: "record.new", type: arm.vector.objVecTypeIdx },
      { op: "value.from_object" },
    ],
  };
}

/**
 * (#7560) A bound function (BoundFunctionCreate, §10.4.1.3): a closure without a funcref or builtin metadata, so the
 * kernel treats it as a function object of its own (its bag, Function.prototype) and no dispatch arm runs it: its calls
 * reach the caller, whose bound rung reads its record `[target, boundThis, ...boundArgs]`.
 */
export function createBoundFunctionType(rootTypeIdx: number, vector: ArgumentVectorLayout): StructTypeDef {
  const { parent, ...shape } = createSignatureWrapperShape("$BoundFunction", rootTypeIdx);
  return {
    ...shape,
    superTypeIdx: parent,
    final: true,
    fields: [
      ...shape.fields,
      { name: "record", type: { kind: "ref_null", typeIdx: vector.objVecTypeIdx }, mutable: false },
    ],
  };
}

/** The data array and length of the vector in `local` (an externref), into `data` and `length`. */
const unpack = (vector: ArgumentVectorLayout, local: number, data: number, length: number): NeutralInstr[] => [
  ...vectorOf(vector, local),
  { op: "record.get", type: vector.objVecTypeIdx, field: 1 },
  { op: "local.set", index: data },
  ...vectorOf(vector, local),
  { op: "record.get", type: vector.objVecTypeIdx, field: 0 },
  { op: "local.set", index: length },
];

/**
 * `arguments(vector, from, tail) -> vector`: a new argument vector of `vector`'s elements from `from` (clamped to its
 * length) followed by `tail`'s (null: none).
 */
export function buildArgumentsDefinition(vector: ArgumentVectorLayout): Definition {
  const [data, length, start, tailData, tailLength, out] = [3, 4, 5, 6, 7, 8];
  const get = (index: number): PlainInstr => ({ op: "local.get", index });
  const head = (): NeutralInstr[] => [get(length), get(start), { op: "i32.sub" }];
  return {
    locals: [
      { name: "data", type: { kind: "ref_null", typeIdx: vector.objVecArrTypeIdx } },
      { name: "length", type: { kind: "i32" } },
      { name: "start", type: { kind: "i32" } },
      { name: "tail_data", type: { kind: "ref_null", typeIdx: vector.objVecArrTypeIdx } },
      { name: "tail_length", type: { kind: "i32" } },
      { name: "out", type: { kind: "ref_null", typeIdx: vector.objVecArrTypeIdx } },
    ],
    body: [
      ...unpack(vector, 0, data, length),
      get(1),
      { op: "i32.trunc_sat_f64_u" },
      get(length),
      get(1),
      { op: "i32.trunc_sat_f64_u" },
      get(length),
      { op: "i32.lt_u" },
      { op: "select" },
      { op: "local.set", index: start },
      get(2),
      { op: "object.is_null" },
      {
        op: "if",
        blockType: { kind: "empty" },
        // No elements: `array.copy` still needs a non-null source, and the head's array serves without allocating.
        then: [get(data), { op: "local.set", index: tailData }],
        else: unpack(vector, 2, tailData, tailLength),
      },
      ...head(),
      get(tailLength),
      { op: "i32.add" },
      { op: "sequence.new_default", type: vector.objVecArrTypeIdx },
      { op: "local.set", index: out },
      ...copy(vector, out, [{ op: "i32.const", value: 0 }], data, [get(start)], head()),
      ...copy(vector, out, head(), tailData, [{ op: "i32.const", value: 0 }], [get(tailLength)]),
      ...head(),
      get(tailLength),
      { op: "i32.add" },
      get(out),
      { op: "object.non_null" },
      { op: "record.new", type: vector.objVecTypeIdx },
      { op: "value.from_object" },
    ],
  };
}

/** `bind(target, vector) -> function`: a new bound function of `target` whose record is `[target, ...vector]`. */
export function buildBindDefinition(vector: ArgumentVectorLayout, boundTypeIdx: number): Definition {
  const [data, length, out] = [2, 3, 4];
  const get = (index: number): PlainInstr => ({ op: "local.get", index });
  const one = (): PlainInstr => ({ op: "i32.const", value: 1 });
  return {
    locals: [
      { name: "data", type: { kind: "ref_null", typeIdx: vector.objVecArrTypeIdx } },
      { name: "length", type: { kind: "i32" } },
      { name: "out", type: { kind: "ref_null", typeIdx: vector.objVecArrTypeIdx } },
    ],
    body: [
      ...unpack(vector, 1, data, length),
      get(length),
      one(),
      { op: "i32.add" },
      { op: "sequence.new_default", type: vector.objVecArrTypeIdx },
      { op: "local.tee", index: out },
      { op: "i32.const", value: 0 },
      get(0),
      { op: "sequence.set", type: vector.objVecArrTypeIdx },
      ...copy(vector, out, [one()], data, [{ op: "i32.const", value: 0 }], [get(length)]),
      { op: "function.null" },
      { op: "i32.const", value: 0 },
      { op: "value.null" },
      get(length),
      one(),
      { op: "i32.add" },
      get(out),
      { op: "object.non_null" },
      { op: "record.new", type: vector.objVecTypeIdx },
      { op: "record.new", type: boundTypeIdx },
      { op: "value.from_object" },
    ],
  };
}

/** `bound(value) -> record`: a bound function's record, null for any other value. */
export function buildBoundDefinition(boundTypeIdx: number): Definition {
  const value: NeutralInstr[] = [{ op: "local.get", index: 0 }, { op: "value.to_object" }];
  return {
    locals: [],
    body: [
      ...value,
      { op: "object.is", type: boundTypeIdx },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "externref" } },
        then: [
          ...value,
          { op: "object.as", type: boundTypeIdx },
          { op: "record.get", type: boundTypeIdx, field: CLOSURE_CAPTURE_FIELD_BASE },
          { op: "value.from_object" },
        ],
        else: [{ op: "value.null" }],
      },
    ],
  };
}
