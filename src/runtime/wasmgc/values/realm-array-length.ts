// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, Instr } from "../../../wasm/model/instructions.js";
import { WELL_KNOWN_SYMBOL_IDS } from "../../contracts/well-known-symbols.js";
import { buildAccessorCall, type BuiltinFunctionPropertyOperands } from "./builtin-function-property-bodies.js";
import { buildClosureUndefinedTest } from "./closure-receiver-bodies.js";
import { kernelGetInto, ROOT_MISS } from "./kernel-get-body.js";
import type { RealmArrayOperands } from "./realm-array-bodies.js";
import { localGet as get, localSet as set, i32Const as n } from "./emit-idioms.js";

export interface LengthConversion {
  readonly kernel: BuiltinFunctionPropertyOperands;
  readonly read: FuncHandle;
}
type Slots = Record<
  "writable" | "value" | "method" | "answer" | "length" | "newLength" | "lengthEntry" | "obj" | "cursor",
  number
>;
const call = (funcIdx: FuncHandle): Instr => ({ op: "call", funcIdx });
const empty = { kind: "empty" } as const;
const f64 = (value: number): Instr => ({ op: "f64.const", value });
const test = (index: number, typeIdx: number): Instr[] => [
  get(index),
  { op: "any.convert_extern" },
  { op: "ref.test", typeIdx },
];

// OrdinaryToPrimitive with number hint. Re-read each method after any
// observable effect. Unrepresented carriers must not become NaN.
function convert(d: RealmArrayOperands, l: Slots): Instr[] {
  const k = d.kernel;
  if (k.boxFamilySymbol === undefined) return [{ op: "unreachable" }];
  // The deletion cursor is free until the subsequent shrink algorithm.
  const status = l.cursor;
  const lookup = (key: Instr[]) => kernelGetInto(d.read, [get(l.value), ...key, get(l.value)], l.method, status);
  const wellKnown = (id: number) => lookup([n(id), call(k.boxFamilySymbol!)]);
  const primitive = (): Instr[] => [
    get(l.answer),
    { op: "ref.is_null" },
    ...buildClosureUndefinedTest(l.answer, d.anyValueTypeIdx),
    { op: "i32.or" },
    get(l.answer),
    call(d.isNumber),
    { op: "i32.or" },
    ...test(l.answer, d.boxedBooleanTypeIdx),
    { op: "i32.or" },
    ...test(l.answer, d.anyStringTypeIdx),
    { op: "i32.or" },
  ];
  const attempt = (name: string): Instr[] => [
    ...lookup(k.text(name)),
    get(l.method),
    call(k.match),
    {
      op: "if",
      blockType: empty,
      then: [
        ...buildAccessorCall(k, l.method, l.value),
        set(l.answer),
        ...primitive(),
        { op: "br_if", depth: 1 },
        ...test(l.answer, d.objectTypeIdx),
        get(l.answer),
        call(k.match),
        { op: "i32.or" },
        { op: "i32.eqz" },
        { op: "if", blockType: empty, then: [{ op: "unreachable" }] },
      ],
    },
  ];
  // A realm that does not hold the root's own `toString` misses it there. Its text, "[object " and the tag, is no
  // number whatever the tag is, so only the read of the tag is left to do. The root's `valueOf` answers the object
  // itself, which goes on to `toString` as the miss does.
  const rootToString: Instr[] = k.rootProperties.some(({ key }) => key === "toString")
    ? []
    : [
        get(status),
        n(ROOT_MISS),
        { op: "i32.eq" },
        {
          op: "if",
          blockType: empty,
          then: [
            ...wellKnown(WELL_KNOWN_SYMBOL_IDS.toStringTag),
            { op: "global.get", index: k.undefinedGlobal },
            set(l.answer),
            { op: "br", depth: 1 },
          ],
        },
      ];
  return [
    ...wellKnown(WELL_KNOWN_SYMBOL_IDS.toPrimitive),
    get(l.method),
    { op: "ref.is_null" },
    ...buildClosureUndefinedTest(l.method, d.anyValueTypeIdx),
    { op: "i32.or" },
    { op: "i32.eqz" },
    {
      op: "if",
      blockType: empty,
      then: [
        get(l.method),
        call(k.match),
        { op: "i32.eqz" },
        { op: "if", blockType: empty, then: d.throwTypeError("Cannot convert object to primitive value") },
        ...buildAccessorCall(k, l.method, l.value, { vector: l.answer, values: [k.text("number")] }),
        set(l.answer),
        ...primitive(),
        { op: "i32.eqz" },
        { op: "if", blockType: empty, then: d.throwTypeError("Cannot convert object to primitive value") },
      ],
      else: [
        {
          op: "block",
          blockType: empty,
          body: [
            ...attempt("valueOf"),
            ...attempt("toString"),
            ...rootToString,
            ...d.throwTypeError("Cannot convert object to primitive value"),
          ],
        },
      ],
    },
    get(l.answer),
    call(d.unboxNumber),
  ];
}

// ArraySetLength compares ToUint32(value) with a fresh ToNumber(value).
// The temporary length holds the first answer until both calls finish.
export function objectLength(d: RealmArrayOperands, l: Slots): Instr[] {
  if (!d.kernel.accessorCalls && !d.kernel.wrapperAllocation) return [{ op: "unreachable" }];
  return [
    ...test(l.value, d.objectTypeIdx),
    { op: "i32.eqz" },
    { op: "if", blockType: empty, then: [{ op: "unreachable" }] },
    // The writable scratch is free until the subsequent shrink algorithm.
    n(0),
    set(l.writable),
    {
      op: "loop",
      blockType: empty,
      body: [
        ...convert(d, l),
        set(l.newLength),
        get(l.writable),
        { op: "i32.eqz" },
        {
          op: "if",
          blockType: empty,
          then: [get(l.newLength), set(l.length), n(1), set(l.writable), { op: "br", depth: 1 }],
        },
      ],
    },
    get(l.length),
    get(l.length),
    f64(2 ** 32),
    { op: "f64.div" },
    { op: "f64.trunc" },
    f64(2 ** 32),
    { op: "f64.mul" },
    { op: "f64.sub" },
    { op: "i64.trunc_sat_f64_s" },
    { op: "i32.wrap_i64" },
    { op: "f64.convert_i32_u" },
    get(l.newLength),
    { op: "f64.ne" },
    { op: "if", blockType: empty, then: d.throwRangeError("Invalid array length") },
    get(l.obj),
    ...structuredClone(d.lengthKey),
    call(d.findOwn),
    set(l.lengthEntry),
  ];
}
