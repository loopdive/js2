// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7670) The realm's half of the `Object` statics that ask about, or change, an object as a whole:
 * SetIntegrityLevel and TestIntegrityLevel (§7.3.15-16; level `extensible` is [[PreventExtensions]] /
 * [[IsExtensible]] alone), the own keys as a realm array (`Object.keys`, `Object.getOwnPropertyNames`), and
 * OrdinaryGetPrototypeOf. The caller has tested the argument's kind. Every body that reads each own property walks
 * them with the realm's one walk (`eachOwnKey`): the kernel's [[OwnPropertyKeys]] order and attribute word.
 *
 * A level is kept as the attributes of each own property, which [[Set]], [[Delete]] and [[DefineOwnProperty]]
 * already read; only the missing extensibility is state of the object.
 */
import type { FuncHandle, Instr } from "../../../wasm/model/instructions.js";
import { INTEGRITY_LEVEL, OWN_KEYS } from "../../contracts/native-realm-catalog.js";
import { argumentVectorEach, argumentVectorElement } from "./argument-vector-bodies.js";
import { settledParent, type BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { eachOwnKey, type OwnKeyWalkOperands } from "./own-key-walk-bodies.js";
import { CREATE_DATA_PROPERTY, type SourceObjectDefinition } from "./source-object-bodies.js";

/** The kernel's roles an integrity level reads and writes (each takes the object, a function's bag behind it). */
export interface ObjectIntegrityOperands extends OwnKeyWalkOperands {
  readonly preventExtensions: FuncHandle;
  readonly isExtensible: FuncHandle;
  /** The kernel's data define `(object, key, value, word)`: a word without a value keeps an accessor. */
  readonly defineData: FuncHandle;
  readonly undefinedValue: readonly Instr[];
  /** The run-time abort where the object the instructions leave is identity-only: its own keys are unknown. */
  readonly abortWhereIdentityOnly: (object: readonly Instr[]) => Instr[];
  /** The run-time abort where it is one of the realm's own objects, whose hidden keys are the engine's. */
  readonly abortWhereRealmObject: (object: readonly Instr[]) => Instr[];
}

const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const n = (value: number): Instr => ({ op: "i32.const", value });
const call = (funcIdx: FuncHandle): Instr => ({ op: "call", funcIdx });
const when = (then: Instr[]): Instr => ({ op: "if", blockType: { kind: "empty" }, then });
const EXTERNREF = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;

/** The walk's locals after the parameters `(object, level or selector)`. */
const WALK = { keys: 2, index: 3, key: 4, word: 5 } as const;
const WALK_LOCALS = [
  { name: "keys", type: EXTERNREF },
  { name: "index", type: I32 },
  { name: "key", type: EXTERNREF },
  { name: "word", type: I32 },
];
/** Whether the level in local 1 is `frozen` and the walked property is a data property. */
const frozenDataProperty = (): Instr[] => [
  get(1),
  n(INTEGRITY_LEVEL.frozen),
  { op: "i32.eq" },
  get(WALK.word),
  n(flags.accessor),
  { op: "i32.and" },
  { op: "i32.eqz" },
  { op: "i32.and" },
];

/**
 * `js.object.set-integrity(object, level)`: [[PreventExtensions]], then for `sealed` and `frozen` every own property
 * is made non-configurable, and for `frozen` a data property read-only too (DefinePropertyOrThrow with only those
 * fields, which an Array's `length` takes like any other).
 */
export function buildSetIntegrityDefinition(d: ObjectIntegrityOperands): SourceObjectDefinition {
  const restrict: Instr[] = [
    get(0),
    get(WALK.key),
    ...d.undefinedValue,
    ...frozenDataProperty(),
    { op: "if", blockType: { kind: "val", type: I32 }, then: [n(flags.writableSpecified)], else: [n(0)] },
    n(flags.configurableSpecified),
    { op: "i32.or" },
    { op: "f64.convert_i32_u" },
    call(d.defineData),
    { op: "drop" },
  ];
  return {
    locals: WALK_LOCALS,
    body: [get(0), call(d.preventExtensions), { op: "drop" }, get(1), when(eachOwnKey(d, [get(0)], WALK, restrict))],
  };
}

/**
 * `js.object.test-integrity(object, level) -> i32`: false for an extensible object; else true for `extensible`, and
 * for `sealed` / `frozen` unless an own property is configurable or, for `frozen`, a writable data property. An
 * identity-only object's unknown properties could only make a level fail, so only its `true` is the abort.
 */
export function buildTestIntegrityDefinition(d: ObjectIntegrityOperands): SourceObjectDefinition {
  const answer = (value: number): Instr[] => [n(value), { op: "return" }];
  const bit = (flag: number): Instr[] => [get(WALK.word), n(flag), { op: "i32.and" }];
  return {
    locals: WALK_LOCALS,
    body: [
      get(0),
      call(d.isExtensible),
      when(answer(0)),
      get(1),
      { op: "i32.eqz" },
      when(answer(1)),
      ...d.abortWhereRealmObject([get(0)]),
      ...eachOwnKey(d, [get(0)], WALK, [
        ...bit(flags.configurable),
        when(answer(0)),
        ...bit(flags.writable),
        when([...frozenDataProperty(), when(answer(0))]),
      ]),
      ...d.abortWhereIdentityOnly([get(0)]),
      n(1),
    ],
  };
}

/** What the own-key array reads beyond the walk: the string type, a list, the realm's array and its index keys. */
export interface OwnKeyArrayOperands extends OwnKeyWalkOperands {
  readonly anyStrTypeIdx: number;
  readonly newVector: FuncHandle;
  readonly push: FuncHandle;
  /** ArrayCreate `(length: f64) -> array`. */
  readonly createArray: FuncHandle;
  /** ToString of an array index `(index: i32) -> key`. */
  readonly indexKey: FuncHandle;
  /** The descriptor pack's public data define `(object, key, value, word)`. */
  readonly defineOwn: FuncHandle;
  /** The run-time abort where the object is one of the realm's own objects, whose hidden keys are the engine's. */
  readonly abortWhereRealmObject: (object: readonly Instr[]) => Instr[];
}

/**
 * `js.object.own-keys(object, selector) -> array`: the own string keys in [[OwnPropertyKeys]] order (§10.1.11), for
 * `OWN_KEYS.enumerable` only the enumerable ones (EnumerableOwnProperties, §7.3.23), as CreateArrayFromList. Every
 * name of one of the realm's own objects is the abort (`abortWhereRealmObject`); its enumerable ones are the program's.
 */
export function buildOwnKeysDefinition(d: OwnKeyArrayOperands): SourceObjectDefinition {
  const [list, array] = [6, 7];
  const collect: Instr[] = [
    get(WALK.key),
    { op: "any.convert_extern" },
    { op: "ref.test", typeIdx: d.anyStrTypeIdx },
    when([
      get(1),
      n(OWN_KEYS.all),
      { op: "i32.eq" },
      get(WALK.word),
      n(flags.enumerable),
      { op: "i32.and" },
      { op: "i32.or" },
      when([get(list), get(WALK.key), call(d.push)]),
    ]),
  ];
  return {
    locals: [...WALK_LOCALS, { name: "list", type: EXTERNREF }, { name: "array", type: EXTERNREF }],
    body: [
      get(1),
      n(OWN_KEYS.all),
      { op: "i32.eq" },
      when(d.abortWhereRealmObject([get(0)])),
      call(d.newVector),
      set(list),
      ...eachOwnKey(d, [get(0)], WALK, collect),
      { op: "f64.const", value: 0 },
      call(d.createArray),
      set(array),
      ...argumentVectorEach(d, [get(list)], WALK.index, 1, [
        get(array),
        get(WALK.index),
        call(d.indexKey),
        ...argumentVectorElement(d, [get(list)], [get(WALK.index)]),
        { op: "f64.const", value: CREATE_DATA_PROPERTY },
        call(d.defineOwn),
      ]),
      get(array),
    ],
  };
}

/**
 * `js.object.prototype-of(object) -> prototype`: OrdinaryGetPrototypeOf of an ordinary object of this realm, `null` at
 * the end of its chain (`settledParent`).
 */
export function buildPrototypeOfDefinition(d: BuiltinFunctionPrototypeOperands): SourceObjectDefinition {
  return { locals: [{ name: "prototype", type: EXTERNREF }], body: [...settledParent(d, 0, 1), get(1)] };
}
