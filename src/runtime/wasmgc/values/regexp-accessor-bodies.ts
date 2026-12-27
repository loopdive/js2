// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7739) The bodies of %RegExp.prototype%'s getters, `(this) -> value` (§22.2.6). `source` and the flag getters share
 * one shape ({@link buildRegExpAccessorBody}): a realm RegExp answers from its own slots; %RegExp.prototype% itself
 * answers the getter's value for it (`"(?:)"` for `source`, `undefined` for a flag); any other receiver is a
 * TypeError. `flags` reads the flag getters through [[Get]] where a program can observe it ({@link buildRegExpFlagsBody}).
 */
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  i32Const as n,
  i32Local,
  ifEmpty,
  increment,
  localGet as get,
  localSet as set,
  localSlotTable,
} from "./emit-idioms.js";
import { kernelGetInto } from "./kernel-get-body.js";
import { abortOnProxy, type ProxyOperand } from "./proxy-realm-bodies.js";
import { ownProtocol, type OwnProtocolOperands, protocolLocals } from "./regexp-own-protocol.js";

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
  /** Each flag getter's key, its flag's code unit and its bit in the flags word, in the order `flags` appends them. */
  readonly flags: readonly (readonly [key: string, unit: number, bit: number])[];
  /** Where the realm makes RegExp objects: what tells those of its own protocol, and `word` reads one's flags word. */
  readonly own?: OwnProtocolOperands & { readonly word: readonly NeutralInstr[] };
  readonly flatStringTypeIdx: number;
  readonly stringDataTypeIdx: number;
  readonly incompatible: readonly NeutralInstr[];
}

/**
 * (#9992) The flags word of `this` into the local `word`: the matcher's where the protocol is the realm's, so that no
 * program code answers a read; else what `observed` leaves there. Its locals begin at `base`.
 */
function flagsWord(own: RegExpFlagsOperands["own"], base: number, word: number, observed: NeutralInstr[]) {
  if (!own) return { locals: [], body: observed };
  const { at, locals } = localSlotTable(base, protocolLocals(own));
  const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });
  const unobserved = [...ownProtocol(own, at), get(at.regexp), ...own.word, set(word), { op: "br", depth: 1 } as const];
  return { locals, body: [block([block(unobserved), ...observed])] };
}

/**
 * `get RegExp.prototype.flags` (§22.2.6.4) over `this`: not an object → TypeError; else, in order, the flag of each
 * getter whose [[Get]] on `this` is truthy (ToBoolean), so a program's own or redefined flag property is honoured.
 * Where nothing can observe the reads, the RegExp's own flags answer for them ({@link flagsWord}).
 */
export function buildRegExpFlagsBody(d: RegExpFlagsOperands): { locals: LocalDef[]; body: NeutralInstr[] } {
  const { at, locals } = localSlotTable(1, {
    value: { name: "value", type: { kind: "externref" } },
    units: { name: "units", type: { kind: "ref_null", typeIdx: d.stringDataTypeIdx } },
    length: i32Local("length"),
    word: i32Local("word"),
  });
  const isObject: NeutralInstr[] = [
    get(0),
    { op: "value.to_object" },
    { op: "object.is", type: d.objectTypeIdx },
    get(0),
    { op: "call", funcIdx: d.match },
    { op: "i32.or" },
  ];
  const observed: NeutralInstr[] = [
    ...abortOnProxy(d, 0),
    ...isObject,
    { op: "i32.eqz" },
    ifEmpty([...d.incompatible]),
    ...d.flags.flatMap(([key, , bit]) => [
      ...kernelGetInto(d.get, [get(0), ...d.text(key), get(0)], at.value),
      get(at.value),
      { op: "call", funcIdx: d.toBoolean } as const,
      ifEmpty([get(at.word), n(bit), { op: "i32.or" }, set(at.word)]),
    ]),
  ];
  const word = flagsWord(d.own, 1 + locals.length, at.word, observed);
  const append = ([, unit, bit]: RegExpFlagsOperands["flags"][number]): NeutralInstr[] => [
    get(at.word),
    n(bit),
    { op: "i32.and" },
    ifEmpty([
      get(at.units),
      get(at.length),
      n(unit),
      { op: "sequence.set", type: d.stringDataTypeIdx },
      ...increment(at.length),
    ]),
  ];
  return {
    locals: [...locals, ...word.locals],
    body: [
      ...word.body,
      n(d.flags.length),
      { op: "sequence.new_default", type: d.stringDataTypeIdx },
      set(at.units),
      ...d.flags.flatMap(append),
      get(at.length),
      n(0),
      get(at.units),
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
