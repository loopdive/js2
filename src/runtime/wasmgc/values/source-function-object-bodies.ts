// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 C, F1b) The body of `js.object.init-function`. A source function object is its closure struct, which the
 * builtin-object kernel's `match` recognises (one ordinal after the builtin entries); its own properties live in an
 * ordinary object in the closure's `$bag`, which this body creates, so the kernel's [[Get]] / [[Set]] answer for a
 * source function as for a builtin one.
 */
import { OBJECT_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING } from "./ordinary-object-descriptor-common.js";
import { NATIVE_OBJECT_INITIAL_CAPACITY, ordinaryObjectStorageFields } from "./ordinary-object-storage-bodies.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import { KIND_GENERATOR, KIND_PROTOTYPE_WRITABLE } from "../../../shared/contracts/function-constructor-kind.js";
import { CLOSURE_BAG_FIELD_IDX } from "./closure-layouts.js";
import {
  buildFunctionLengthNameSeed,
  isConstructorBit,
  markBagFlag,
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

const get = (index: number): Instr => ({ op: "local.get", index });
/** Immutable internal identity for methods selected by the ASCII loop proof. */
export const ASCII_METHOD_IDENTITY_FIELD = OBJECT_FIELD.nextSeq + 1;
/** (#8327) Immutable source text of a function whose object carries one (`$SourceFunctionBag`). */
export const SOURCE_TEXT_FIELD = OBJECT_FIELD.nextSeq + 1;

/**
 * (#8327) `js.object.source-text(function) -> externref`: the text Function.prototype.toString answers for a function
 * value, or null where its object carries none: a built-in or bound function (no source closure), or a source closure
 * whose bag is not a `$SourceFunctionBag` (a method, an ASCII-identity method, a function of a TypeScript file).
 */
export function sourceTextBody(k: BuiltinFunctionPrototypeOperands, bag: number): SourceObjectDefinition {
  const none: Instr[] = [{ op: "ref.null.extern" }];
  const closureBag: Instr[] = [
    get(0),
    { op: "any.convert_extern" },
    { op: "ref.cast", typeIdx: k.rootTypeIdx },
    { op: "struct.get", typeIdx: k.rootTypeIdx, fieldIdx: CLOSURE_BAG_FIELD_IDX },
    { op: "any.convert_extern" },
    { op: "local.tee", index: 1 },
  ];
  const text: Instr[] = [
    get(1),
    { op: "ref.cast", typeIdx: bag },
    { op: "struct.get", typeIdx: bag, fieldIdx: SOURCE_TEXT_FIELD },
    { op: "extern.convert_any" },
  ];
  const result = { kind: "val", type: { kind: "externref" } } as const;
  return {
    locals: [{ name: "bag", type: { kind: "anyref" } }],
    body: [
      get(0),
      { op: "any.convert_extern" },
      { op: "ref.test", typeIdx: k.rootTypeIdx },
      {
        op: "if",
        blockType: result,
        then: [
          ...closureBag,
          { op: "ref.test", typeIdx: bag },
          { op: "if", blockType: result, then: text, else: none },
        ],
        else: none,
      },
    ],
  };
}

/**
 * Descriptor words: `constructor` writable and configurable (0xbd); (#7489) `caller` none of the three (0xb8); (#7840)
 * `prototype` the same plus the constructor kind's `KIND_PROTOTYPE_WRITABLE` bit, which is the word's own `writable`
 * bit: writable only (0xb9) for a function, none of the three for a class.
 */
const CONSTRUCTOR_DESCRIPTOR = 0xbd;
const CALLER_DESCRIPTOR = 0xb8;
const word = (descriptor: number): Instr[] => [{ op: "f64.const", value: descriptor }];
const prototypeDescriptor = (kind: Instr): Instr[] => [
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
  key: readonly Instr[],
  value: readonly Instr[],
  descriptor: Instr[],
): Instr[] => [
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
 * constructor, V8's own `caller` (`null`, read only); then, for a constructor (a nonzero `FUNCTION_CONSTRUCTOR_KIND`:
 * a function declaration or expression, or (#7840) a class), MakeConstructor's `prototype`, a fresh ordinary object
 * whose `constructor` is the closure. Own keys are therefore in the specification's order, with `caller` where V8 puts
 * it. (#7354 O2) A function without [[Construct]] gets the bag's not-a-constructor bit instead, which `new` asks.
 */
export function buildSourceFunctionInitDefinition(d: {
  readonly kernel: BuiltinFunctionPrototypeOperands;
  readonly create: SourceObjectCreateOperands;
  readonly prototypeKey: readonly Instr[];
  readonly constructorKey: readonly Instr[];
  readonly callerKey: readonly Instr[];
  readonly sourceText?: boolean;
  readonly methodBagType?: number;
  /** (#8038) Where the realm holds generator functions: the global of %GeneratorPrototype%. */
  readonly generatorPrototype?: number;
}): SourceObjectDefinition {
  const { kernel, methodBagType } = d;
  const bag = methodBagType === undefined ? 5 : 6;
  const prototype = bag + 1;
  const createBag: Instr[] =
    methodBagType === undefined
      ? [{ op: "call", funcIdx: kernel.createNull }]
      : [
          { op: "ref.null", typeIdx: kernel.objectTypeIdx },
          ...ordinaryObjectStorageFields(
            kernel.mapTypeIdx,
            NATIVE_OBJECT_INITIAL_CAPACITY,
            ORDINARY_OBJECT_DESCRIPTOR_ENCODING.nullPrototype,
          ),
          get(5),
          ...(d.sourceText ? [{ op: "any.convert_extern" } as Instr] : []),
          { op: "struct.new", typeIdx: methodBagType },
          { op: "extern.convert_any" },
        ];
  return {
    locals: [
      { name: "bag", type: { kind: "externref" } },
      { name: "prototype", type: { kind: "externref" } },
    ],
    body: [
      get(0),
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: kernel.rootTypeIdx },
      ...createBag,
      { op: "local.tee", index: bag },
      { op: "struct.set", typeIdx: kernel.rootTypeIdx, fieldIdx: CLOSURE_BAG_FIELD_IDX },
      ...buildFunctionLengthNameSeed(kernel, () => [get(bag)], kernel.defineDataBody, [get(2)], [get(1)]),
      get(4),
      {
        op: "if",
        blockType: { kind: "empty" },
        then: defineData(kernel, bag, d.callerKey, [{ op: "ref.null.extern" }], word(CALLER_DESCRIPTOR)),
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
  otherwise: Instr[],
): Instr[] {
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
        ...markBagFlag(kernel, [get(bag)], REALM_BRAND.generatorFunction),
        ...readBuiltinRealmGlobal(kernel, d.generatorPrototype),
        { op: "any.convert_extern" },
        { op: "ref.cast", typeIdx: kernel.objectTypeIdx },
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
 * class's constructor to its heritage, a constructor (§15.7.14 steps 8.h and 13): the closure's bag becomes a
 * `$DerivedConstructorBag` of the same own properties that holds the heritage as the closure's [[Prototype]].
 */
export function buildLinkConstructorHeritageDefinition(
  kernel: BuiltinFunctionPrototypeOperands,
  bagType: number,
): SourceObjectDefinition {
  const bag = 2;
  const closure: Instr[] = [get(0), { op: "any.convert_extern" }, { op: "ref.cast", typeIdx: kernel.rootTypeIdx }];
  return {
    locals: [{ name: "bag", type: { kind: "ref_null", typeIdx: kernel.objectTypeIdx } }],
    body: [
      ...closure,
      ...closure,
      { op: "struct.get", typeIdx: kernel.rootTypeIdx, fieldIdx: CLOSURE_BAG_FIELD_IDX },
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: kernel.objectTypeIdx },
      { op: "local.set", index: bag },
      ...Object.values(OBJECT_FIELD).flatMap((fieldIdx): Instr[] => [
        get(bag),
        { op: "struct.get", typeIdx: kernel.objectTypeIdx, fieldIdx },
      ]),
      get(1),
      { op: "struct.new", typeIdx: bagType },
      { op: "extern.convert_any" },
      { op: "struct.set", typeIdx: kernel.rootTypeIdx, fieldIdx: CLOSURE_BAG_FIELD_IDX },
    ],
  };
}

/** (#7354 O2) `js.object.is-constructor(function) -> i32`: IsConstructor of a function object, its bag's bit. */
export function buildSourceFunctionIsConstructorDefinition(
  kernel: BuiltinFunctionPrototypeOperands,
): SourceObjectDefinition {
  return {
    locals: [],
    body: [...isConstructorBit(kernel, [get(0), { op: "call", funcIdx: kernel.bag }])],
  };
}
