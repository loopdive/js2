// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 C, F1b) The body of `js.object.init-function`. A source function object is its closure struct, which the
 * builtin-object kernel's `match` recognises (one ordinal after the builtin entries); its own properties live in an
 * ordinary object in the closure's `$bag`, which this body creates, so the kernel's [[Get]] / [[Set]] answer for a
 * source function as for a builtin one.
 */
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING, markBrand } from "./ordinary-object-descriptor-common.js";
import { NATIVE_OBJECT_INITIAL_CAPACITY, ordinaryObjectStorageFields } from "./ordinary-object-storage-bodies.js";
import { PROP_ENTRY_FIELD } from "./object-layouts.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { KIND_GENERATOR, KIND_PROTOTYPE_WRITABLE } from "../../../shared/contracts/function-constructor-kind.js";
import { CLOSURE_BAG_FIELD_IDX } from "./closure-layouts.js";
import {
  buildFunctionLengthNameSeed,
  isConstructorBit,
  markNotConstructor,
  readBuiltinRealmGlobal,
} from "./builtin-function-bodies.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import {
  sourceObjectCreate,
  type SourceObjectCreateOperands,
  type SourceObjectDefinition,
} from "./source-object-bodies.js";

/** (#8368) The field of a `$DerivedConstructorBag` with the source text its closure keeps, after the heritage. */
const linkedTextSlot = (kernel: BuiltinFunctionPrototypeOperands): number => kernel.firstSlot + 1;
const I32_RESULT = { kind: "val", type: { kind: "i32" } } as const;
const TEXT_RESULT = { kind: "val", type: { kind: "externref" } } as const;

/** (#8368) The source text of a linked bag, `object`, or null; `otherwise` for a bag that holds no [[Prototype]]. */
function linkedText(
  k: BuiltinFunctionPrototypeOperands,
  object: readonly NeutralInstr[],
  otherwise: NeutralInstr[],
): NeutralInstr[] {
  const type = k.derivedConstructorBag;
  if (type === undefined) return otherwise;
  return [
    ...object,
    { op: "object.is", type },
    {
      op: "if",
      blockType: TEXT_RESULT,
      then: [...object, { op: "object.as", type }, { op: "record.get", type, field: linkedTextSlot(k) }],
      else: otherwise,
    },
  ];
}

/** (#8327) Whether a function has a source text (`check`), or the text. */
export function sourceTextBody(
  k: BuiltinFunctionPrototypeOperands,
  bag: number,
  check: boolean,
): SourceObjectDefinition {
  const object: NeutralInstr[] = [
    get(0),
    { op: "value.to_object" },
    { op: "object.as", type: k.rootTypeIdx },
    { op: "record.get", type: k.rootTypeIdx, field: CLOSURE_BAG_FIELD_IDX },
    { op: "value.to_object" },
  ];
  if (check)
    return {
      locals: [],
      body: [
        get(0),
        { op: "value.to_object" },
        { op: "object.is", type: k.rootTypeIdx },
        {
          op: "if",
          blockType: I32_RESULT,
          then: hasText(k, bag, object),
          else: [{ op: "i32.const", value: 0 }],
        },
      ],
    };
  return {
    locals: [],
    body: linkedText(k, object, [
      ...object,
      { op: "object.as", type: bag },
      { op: "record.get", type: bag, field: k.firstSlot },
    ]),
  };
}

/** Whether the bag `object` holds a source text: a source function's own, or (#8368) the one it kept when linked. */
const hasText = (k: BuiltinFunctionPrototypeOperands, bag: number, object: NeutralInstr[]): NeutralInstr[] => {
  const own: NeutralInstr[] = [...object, { op: "object.is", type: bag }];
  if (k.derivedConstructorBag === undefined) return own;
  return [
    ...own,
    ...linkedText(k, object, [{ op: "value.null" }]),
    { op: "value.to_object" },
    { op: "object.is_null" },
    { op: "i32.eqz" },
    { op: "i32.or" },
  ];
};
const get = (index: number): PlainInstr => ({ op: "local.get", index });

/**
 * Descriptor words: `constructor` writable and configurable (0xbd); (#7489) `caller` none of the three (0xb8); (#7840)
 * `prototype` the same plus the constructor kind's `KIND_PROTOTYPE_WRITABLE` bit, which is the word's own `writable`
 * bit: writable only (0xb9) for a function, none of the three for a class.
 */
const CONSTRUCTOR_DESCRIPTOR = 0xbd;
const CALLER_DESCRIPTOR = 0xb8;
const word = (descriptor: number): NeutralInstr[] => [{ op: "f64.const", value: descriptor }];
const prototypeDescriptor = (kind: NeutralInstr): NeutralInstr[] => [
  kind,
  { op: "i32.const", value: KIND_PROTOTYPE_WRITABLE },
  { op: "i32.and" },
  { op: "i32.const", value: CALLER_DESCRIPTOR },
  { op: "i32.or" },
  { op: "f64.convert_i32_u" },
];
/** Define the data property `key` of the object in local `target`. */
const defineData = (
  kernel: BuiltinFunctionPrototypeOperands,
  target: number,
  key: readonly NeutralInstr[],
  value: readonly NeutralInstr[],
  descriptor: NeutralInstr[],
): NeutralInstr[] => [
  get(target),
  ...structuredClone(key),
  ...value,
  ...descriptor,
  { op: "call", funcIdx: kernel.defineDataBody },
  { op: "drop" },
];
/**
 * `js.object.init-function(closure, name, length, constructor, ownsCaller)`: the bag, an ordinary object with a null
 * [[Prototype]] (the closure's own [[Prototype]] is %Function.prototype%, which the kernel answers); then
 * OrdinaryFunctionCreate's `length` and SetFunctionName's `name` (the builtin seeding); then (#7489), for a sloppy
 * constructor, an own read-only `caller` in V8's shape whose value is `d.caller.value`; then, for a constructor (a
 * nonzero `FUNCTION_CONSTRUCTOR_KIND`: a function declaration or expression, or (#7840) a class), MakeConstructor's
 * `prototype`, a fresh ordinary object whose `constructor` is the closure. Own keys are therefore in the
 * specification's order, with `caller` where V8 puts it. (#7354 O2) A function without [[Construct]] gets the bag's
 * not-a-constructor bit instead, which `new` asks.
 */
export function buildSourceFunctionInitDefinition(d: {
  readonly kernel: BuiltinFunctionPrototypeOperands;
  readonly create: SourceObjectCreateOperands;
  readonly prototypeKey: readonly NeutralInstr[];
  readonly constructorKey: readonly NeutralInstr[];
  /**
   * (#9371) The own `caller` of a sloppy function: its key and its value, `undefined`. The value is
   * implementation-defined (§17.1 forbids only a strict function); `undefined` is the answer a program that does not
   * track its active caller can give, and the one test262's ES5 caller tests accept ("extension not supported").
   */
  readonly caller: { readonly key: readonly NeutralInstr[]; readonly value: readonly NeutralInstr[] };
  readonly methodBagType?: number;
  /** (#8038) Where the realm holds generator functions: the global of %GeneratorPrototype%. */
  readonly generatorPrototype?: number;
}): SourceObjectDefinition {
  const { kernel, methodBagType } = d;
  const bag = methodBagType === undefined ? 5 : 6;
  const prototype = bag + 1;
  const createBag: NeutralInstr[] =
    methodBagType === undefined
      ? [{ op: "call", funcIdx: kernel.createNull }]
      : [
          { op: "object.null", type: kernel.objectTypeIdx },
          ...ordinaryObjectStorageFields(
            kernel.mapTypeIdx,
            NATIVE_OBJECT_INITIAL_CAPACITY,
            kernel.firstSlot,
            ORDINARY_OBJECT_DESCRIPTOR_ENCODING.nullPrototype,
          ),
          get(5),
          { op: "record.new", type: methodBagType },
          { op: "value.from_object" },
        ];
  return {
    locals: [
      { name: "bag", type: { kind: "externref" } },
      { name: "prototype", type: { kind: "externref" } },
    ],
    body: [
      get(0),
      { op: "value.to_object" },
      { op: "object.as", type: kernel.rootTypeIdx },
      ...createBag,
      { op: "local.tee", index: bag },
      { op: "record.set", type: kernel.rootTypeIdx, field: CLOSURE_BAG_FIELD_IDX },
      ...buildFunctionLengthNameSeed(kernel, () => [get(bag)], kernel.defineDataBody, [get(2)], [get(1)]),
      get(4),
      {
        op: "if",
        blockType: { kind: "empty" },
        then: defineData(kernel, bag, d.caller.key, d.caller.value, word(CALLER_DESCRIPTOR)),
      },
      ...generatorOr(d, bag, prototype, [
        get(3),
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            ...sourceObjectCreate(d.create),
            { op: "local.set", index: prototype },
            ...defineData(kernel, prototype, d.constructorKey, [get(0)], word(CONSTRUCTOR_DESCRIPTOR)),
            ...defineData(kernel, bag, d.prototypeKey, [get(prototype)], prototypeDescriptor(get(3))),
          ],
          else: markNotConstructor(kernel, [get(bag)]),
        },
      ]),
    ],
  };
}

/**
 * (#8038) `otherwise`, unless the kind is a generator's (§15.5.4 InstantiateGeneratorFunctionObject): then its bag
 * carries the generator-function brand (its [[Prototype]] is %GeneratorFunction.prototype%, the kernel's
 * `sourceClosurePrototype`), and its writable `prototype` is a fresh object that
 * inherits %GeneratorPrototype% and has no `constructor`.
 */
function generatorOr(
  d: Parameters<typeof buildSourceFunctionInitDefinition>[0],
  bag: number,
  prototype: number,
  otherwise: NeutralInstr[],
): NeutralInstr[] {
  if (d.generatorPrototype === undefined) return otherwise;
  const { kernel } = d;
  return [
    get(3),
    { op: "i32.const", value: KIND_GENERATOR },
    { op: "i32.and" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        ...markBrand(kernel.objectTypeIdx, [get(bag)], REALM_BRAND.generatorFunction),
        ...readBuiltinRealmGlobal(kernel, d.generatorPrototype),
        { op: "value.to_object" },
        { op: "object.as", type: kernel.objectTypeIdx },
        { op: "call", funcIdx: d.create.createWithPrototype },
        { op: "local.set", index: prototype },
        ...defineData(kernel, bag, d.prototypeKey, [get(prototype)], prototypeDescriptor(get(3))),
        ...markNotConstructor(kernel, [get(bag)]),
      ],
      else: otherwise,
    },
  ];
}

/**
 * (#8167) `js.object.link-constructor-heritage(closure, heritage)`: ClassDefinitionEvaluation's link of a derived
 * class's constructor to its heritage, a constructor (§15.7.14 steps 8.h and 13), or (#9020) `Object.setPrototypeOf`'s
 * of any source function: the closure's bag becomes a `$DerivedConstructorBag` of the same own properties that
 * holds the new prototype. (#8368) Where the realm keeps source texts (`sourceBag`), it holds the closure's too, or null.
 */
export function buildLinkConstructorHeritageDefinition(
  kernel: BuiltinFunctionPrototypeOperands,
  bagType: number,
  sourceBag: number | undefined,
): SourceObjectDefinition {
  const bag = 2;
  const closure: NeutralInstr[] = [get(0), { op: "value.to_object" }, { op: "object.as", type: kernel.rootTypeIdx }];
  return {
    locals: [{ name: "bag", type: { kind: "ref_null", typeIdx: kernel.objectTypeIdx } }],
    body: [
      ...closure,
      ...closure,
      { op: "record.get", type: kernel.rootTypeIdx, field: CLOSURE_BAG_FIELD_IDX },
      { op: "value.to_object" },
      { op: "object.as", type: kernel.objectTypeIdx },
      { op: "local.set", index: bag },
      ...Array.from({ length: kernel.firstSlot }).flatMap((_, fieldIdx): NeutralInstr[] => [
        get(bag),
        { op: "record.get", type: kernel.objectTypeIdx, field: fieldIdx },
      ]),
      get(1),
      ...(sourceBag === undefined ? [] : keptText(kernel, sourceBag, bag)),
      { op: "record.new", type: bagType },
      { op: "value.from_object" },
      { op: "record.set", type: kernel.rootTypeIdx, field: CLOSURE_BAG_FIELD_IDX },
    ],
  };
}

/** The source text of the bag in local `bag`, or null where it was created without one. */
const keptText = (kernel: BuiltinFunctionPrototypeOperands, sourceBag: number, bag: number): NeutralInstr[] => [
  get(bag),
  { op: "object.is", type: sourceBag },
  {
    op: "if",
    blockType: TEXT_RESULT,
    then: [
      get(bag),
      { op: "object.as", type: sourceBag },
      { op: "record.get", type: sourceBag, field: kernel.firstSlot },
    ],
    else: linkedText(kernel, [get(bag)], [{ op: "value.null" }]),
  },
];

/** (#7354 O2) `js.object.is-constructor(function) -> i32`: IsConstructor of a function object, its bag's bit. */
export function buildSourceFunctionIsConstructorDefinition(
  kernel: BuiltinFunctionPrototypeOperands,
): SourceObjectDefinition {
  return {
    locals: [],
    body: [...isConstructorBit(kernel, [get(0), { op: "call", funcIdx: kernel.bag }])],
  };
}

/** (#9020) `js.object.owns-read-only(object, key) -> i32`: whether an own property `key` is there and not writable. */
export function buildOwnsReadOnlyDefinition(kernel: BuiltinFunctionPrototypeOperands): SourceObjectDefinition {
  const entry = 2;
  return {
    locals: [{ name: "entry", type: { kind: "ref_null", typeIdx: kernel.entryTypeIdx } }],
    body: [
      get(0),
      get(1),
      { op: "call", funcIdx: kernel.findOwn },
      { op: "local.tee", index: entry },
      { op: "object.is_null" },
      {
        op: "if",
        blockType: I32_RESULT,
        then: [{ op: "i32.const", value: 0 }],
        else: [
          get(entry),
          { op: "record.get", type: kernel.entryTypeIdx, field: PROP_ENTRY_FIELD.flags },
          { op: "i32.const", value: ORDINARY_OBJECT_DESCRIPTOR_ENCODING.writable },
          { op: "i32.and" },
          { op: "i32.eqz" },
        ],
      },
    ],
  };
}
