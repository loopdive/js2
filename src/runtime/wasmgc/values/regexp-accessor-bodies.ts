// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7739) The bodies of %RegExp.prototype%'s getters, `(this) -> value` (§22.2.6). `source` and the flag getters share
 * one shape ({@link buildRegExpAccessorBody}): a realm RegExp answers from its own slots; %RegExp.prototype% itself
 * answers the getter's value for it (`"(?:)"` for `source`, `undefined` for a flag); any other receiver is a
 * TypeError. `flags` reads the flag getters through [[Get]] ({@link buildRegExpFlagsBody}).
 */
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { kernelGetInto } from "./kernel-get-body.js";
import { abortOnProxy, type ProxyOperand } from "./proxy-realm-bodies.js";

export interface RegExpAccessorOperands {
  /** Where the realm creates RegExp objects: their carrier, and the answer `read` leaves from one on the stack. */
  readonly regexp?: { readonly carrierTypeIdx: number; readonly read: readonly NeutralInstr[] };
  /** The global holding %RegExp.prototype%. */
  readonly prototype: number;
  readonly sameValue: FuncHandle;
  readonly prototypeAnswer: readonly NeutralInstr[];
  readonly incompatible: readonly NeutralInstr[];
}

export interface RegExpFlagsOperands extends ProxyOperand {
  readonly objectTypeIdx: number;
  /** The kernel's function-object ordinal (0: not a function object). */
  readonly match: FuncHandle;
  /** The kernel's [[Get]] `(object, key, receiver) -> (status, value)`. */
  readonly get: FuncHandle;
  readonly toBoolean: FuncHandle;
  /** A realm string literal as an externref. */
  readonly text: (value: string) => NeutralInstr[];
  /** Each flag getter's key and its flag's code unit, in the order `flags` appends them. */
  readonly flags: readonly (readonly [key: string, unit: number])[];
  readonly flatStringTypeIdx: number;
  readonly stringDataTypeIdx: number;
  readonly incompatible: readonly NeutralInstr[];
}

/**
 * `get RegExp.prototype.flags` (§22.2.6.4) over `this`: not an object → TypeError; else, in order, the flag of each
 * getter whose [[Get]] on `this` is truthy (ToBoolean), so a program's own or redefined flag property is honoured.
 */
export function buildRegExpFlagsBody(d: RegExpFlagsOperands): { locals: LocalDef[]; body: NeutralInstr[] } {
  const [value, units, length] = [1, 2, 3];
  const get = (index: number): PlainInstr => ({ op: "local.get", index });
  const isObject: NeutralInstr[] = [
    get(0),
    { op: "value.to_object" },
    { op: "object.is", type: d.objectTypeIdx },
    get(0),
    { op: "call", funcIdx: d.match },
    { op: "i32.or" },
  ];
  const append = ([key, unit]: readonly [string, number]): NeutralInstr[] => [
    ...kernelGetInto(d.get, [get(0), ...d.text(key), get(0)], value),
    get(value),
    { op: "call", funcIdx: d.toBoolean },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        get(units),
        get(length),
        { op: "i32.const", value: unit },
        { op: "sequence.set", type: d.stringDataTypeIdx },
        get(length),
        { op: "i32.const", value: 1 },
        { op: "i32.add" },
        { op: "local.set", index: length },
      ],
    },
  ];
  return {
    locals: [
      { name: "value", type: { kind: "externref" } },
      { name: "units", type: { kind: "ref_null", typeIdx: d.stringDataTypeIdx } },
      { name: "length", type: { kind: "i32" } },
    ],
    body: [
      ...abortOnProxy(d, 0),
      ...isObject,
      { op: "i32.eqz" },
      { op: "if", blockType: { kind: "empty" }, then: [...d.incompatible] },
      { op: "i32.const", value: d.flags.length },
      { op: "sequence.new_default", type: d.stringDataTypeIdx },
      { op: "local.set", index: units },
      ...d.flags.flatMap(append),
      get(length),
      { op: "i32.const", value: 0 },
      get(units),
      { op: "object.non_null" },
      { op: "record.new", type: d.flatStringTypeIdx },
      { op: "value.from_object" },
    ],
  };
}

export function buildRegExpAccessorBody(d: RegExpAccessorOperands): { locals: LocalDef[]; body: NeutralInstr[] } {
  const receiver: NeutralInstr[] = [{ op: "local.get", index: 0 }, { op: "value.to_object" }];
  const answer = (value: readonly NeutralInstr[]): NeutralInstr[] => [...value, { op: "return" }];
  const fromRegExp: NeutralInstr[] = d.regexp
    ? [
        ...receiver,
        { op: "object.is", type: d.regexp.carrierTypeIdx },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [...receiver, { op: "object.as", type: d.regexp.carrierTypeIdx }, ...answer(d.regexp.read)],
        },
      ]
    : [];
  return {
    locals: [],
    body: [
      ...fromRegExp,
      { op: "local.get", index: 0 },
      { op: "global.get", index: d.prototype },
      { op: "call", funcIdx: d.sameValue },
      { op: "if", blockType: { kind: "empty" }, then: answer(d.prototypeAnswer) },
      ...d.incompatible,
    ],
  };
}
