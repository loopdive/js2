// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9401) An object whose prototype became a proxy. A record's link holds an ordinary object alone, so it holds a stand-in
 * (`$ProxyLink`) that keeps the proxy in its slot. (#9722) A function as the prototype takes the proxy's place there.
 * Such an object, and each one that inherits from it, is a value of the
 * proxy kind from then on: `is-proxy`, `proxy-target` and `proxy-link` answer it as they do one that `create-linked` made,
 * but that it holds its own properties itself. A realm body that gets one as an ordinary object finds the proxy where it
 * goes on to the prototype (`entryLink`), and aborts there, as `is-proxy` does for an object with internal slots; the
 * stand-in's mark and its unresolved null link keep the quicker walks away. (#9756) A function keeps its changed prototype
 * in its bag, which holds a proxy as it is, so it needs no stand-in.
 */
import type { BlockType, FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { BRAND_NUMBER_BITS, REALM_BRAND } from "../../../shared/contracts/realm-brands.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import { CLOSURE_BAG_FIELD_IDX } from "./closure-layouts.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING, brandNumber, testBrand } from "./ordinary-object-descriptor-common.js";

type Definition = { readonly locals: LocalDef[]; readonly body: NeutralInstr[] };

/**
 * The fields of a proxy's carrier. `link`: null for a proxy. `holder`, only where ordinary objects have optional fields:
 * the object that has the proxy's (`object-holder-bodies.ts`).
 */
export const PROXY_FIELD = { target: 0, handler: 1, link: 2, holder: 3 } as const;

export interface ProxyLinkOperands {
  readonly proxyTypeIdx: number;
  readonly objectTypeIdx: number;
  readonly linkTypeIdx: number;
  /** The field of the stand-in that holds the proxy: the one after an ordinary object's. */
  readonly slot: number;
  /** The global that is 1 once an object or a function was linked to a proxy: `is-proxy` walks no prototypes before. */
  readonly linked: number;
  /** (#9756) Where functions change their prototype: the closures' root type, and the bag that holds it in `slot`. */
  readonly functions?: { readonly rootTypeIdx: number; readonly bagTypeIdx: number; readonly slot: number };
}

const get = (index: number): NeutralInstr => ({ op: "local.get", index });
const answer = (value: number): NeutralInstr[] => [{ op: "i32.const", value }, { op: "return" }];
const when = (then: NeutralInstr[]): NeutralInstr => ({ op: "if", blockType: { kind: "empty" }, then });
/** The link of the ordinary object that `object` pushes. */
export const linkOf = ({ objectTypeIdx }: ProxyLinkOperands, object: readonly NeutralInstr[]): NeutralInstr[] => [
  ...object,
  { op: "value.to_object" },
  { op: "object.as", type: objectTypeIdx },
  { op: "record.get", type: objectTypeIdx, field: OBJECT_FIELD.proto },
];

/** (#9723) Ends a walk of the realm at the value in the local `value`, a link's, with `answered` where it is a proxy. */
export const answerAtProxy = (d: ProxyLinkOperands, value: number, answered: number): NeutralInstr[] => [
  get(value),
  { op: "value.to_object" },
  { op: "object.is", type: d.proxyTypeIdx },
  when(answer(answered)),
];

/** (#9723) The link of the value in the local `value` where it is of the proxy carrier, null for a proxy; else `otherwise`. */
export const carrierLink = (d: ProxyLinkOperands, value: number, otherwise: NeutralInstr[]): NeutralInstr[] => [
  get(value),
  { op: "value.to_object" },
  { op: "object.is", type: d.proxyTypeIdx },
  {
    op: "if",
    blockType: { kind: "val", type: { kind: "externref" } },
    then: [
      get(value),
      { op: "value.to_object" },
      { op: "object.as", type: d.proxyTypeIdx },
      { op: "record.get", type: d.proxyTypeIdx, field: PROXY_FIELD.link },
    ],
    else: otherwise,
  },
];

/** The [[Prototype]] of the ordinary object that `object` pushes, where it is a proxy, else `otherwise`: an externref. */
export const linkedProxy = (
  d: ProxyLinkOperands,
  object: readonly NeutralInstr[],
  otherwise: NeutralInstr[],
): NeutralInstr[] => [
  ...linkOf(d, object),
  { op: "object.is", type: d.linkTypeIdx },
  {
    op: "if",
    blockType: { kind: "val", type: { kind: "externref" } },
    then: [
      ...linkOf(d, object),
      { op: "object.as", type: d.linkTypeIdx },
      { op: "record.get", type: d.linkTypeIdx, field: d.slot },
      { op: "value.from_object" },
    ],
    else: otherwise,
  },
];

type FunctionLinks = NonNullable<ProxyLinkOperands["functions"]>;

/** The bag of the function that `fn` pushes, an anyref. */
const bagOf = ({ rootTypeIdx }: FunctionLinks, fn: readonly NeutralInstr[]): NeutralInstr[] => [
  ...fn,
  { op: "value.to_object" },
  { op: "object.as", type: rootTypeIdx },
  { op: "record.get", type: rootTypeIdx, field: CLOSURE_BAG_FIELD_IDX },
  { op: "value.to_object" },
];

/** `ofFunction` where `value` pushes a function, else `otherwise`: both leave what `blockType` says. */
export const byFunctionLink = (
  { functions }: ProxyLinkOperands,
  value: readonly NeutralInstr[],
  ofFunction: (functions: FunctionLinks) => NeutralInstr[],
  otherwise: NeutralInstr[],
  blockType: BlockType,
): NeutralInstr[] =>
  functions === undefined
    ? otherwise
    : [
        ...value,
        { op: "value.to_object" },
        { op: "object.is", type: functions.rootTypeIdx },
        { op: "if", blockType, then: ofFunction(functions), else: otherwise },
      ];

/** (#9756) The changed [[Prototype]] of the function that `fn` pushes: an externref. */
export const functionLink = (functions: FunctionLinks, fn: readonly NeutralInstr[]): NeutralInstr[] => [
  ...bagOf(functions, fn),
  { op: "object.as", type: functions.bagTypeIdx },
  { op: "record.get", type: functions.bagTypeIdx, field: functions.slot },
];

/**
 * (#9756) Moves the externref in the local `value` from a function along the functions it inherits from to the first
 * prototype that is none. Returns 1 where that is a proxy, and 0 where a function still has the prototype it was made with.
 */
const skipFunctions = (d: ProxyLinkOperands, value: number): NeutralInstr[] => {
  const step = (functions: FunctionLinks): NeutralInstr[] => [
    ...bagOf(functions, [get(value)]),
    { op: "object.is", type: functions.bagTypeIdx },
    { op: "i32.eqz" },
    when(answer(0)),
    ...functionLink(functions, [get(value)]),
    { op: "local.set", index: value },
    ...answerAtProxy(d, value, 1),
    { op: "br", depth: 1 },
  ];
  const empty = { kind: "empty" } as const;
  return d.functions === undefined
    ? []
    : [{ op: "loop", blockType: empty, body: byFunctionLink(d, [get(value)], step, [], empty) }];
};

/** (#9756) Has `is-proxy` walk prototypes from now on where the externref in the local `value` is a proxy. */
export const noteLinkedProxy = (d: ProxyLinkOperands, value: number): NeutralInstr[] => [
  get(value),
  { op: "value.to_object" },
  { op: "object.is", type: d.proxyTypeIdx },
  when([
    { op: "i32.const", value: 1 },
    { op: "global.set", index: d.linked },
  ]),
];
/** The types whose objects have internal slots and no brand. */
export interface SlottedTypes {
  readonly wrappers: readonly number[];
  readonly promises: readonly number[];
}

/** The numbered brands that a value of the proxy kind may have: only `requireBrand`, which finds them on it, reads their slots. */
const COLLECTIONS = [REALM_BRAND.Map, REALM_BRAND.Set, REALM_BRAND.WeakMap, REALM_BRAND.WeakSet];

/**
 * An i32: whether the ordinary object that `object` pushes has internal slots: a brand but the array's, the arguments
 * object's and the keyed collections', one of the types `slotted`, or a mark of the realm's own objects. The sites that
 * read a slot take a value of the proxy kind for one without it, so such an object must not become one: `is-proxy`
 * aborts on it.
 */
const hasSlots = (
  d: ProxyLinkOperands,
  slotted: readonly number[],
  object: readonly NeutralInstr[],
): NeutralInstr[] => {
  const { nonExtensible, sealed, frozen, nullPrototype, arrayExotic } = ORDINARY_OBJECT_DESCRIPTOR_ENCODING;
  const bits = nonExtensible | sealed | frozen | nullPrototype | arrayExotic | REALM_BRAND.arguments;
  const flags: NeutralInstr[] = [...object, { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.flags }];
  return [
    ...brandNumber(flags),
    { op: "i32.eqz" },
    ...COLLECTIONS.flatMap((brand): NeutralInstr[] => [...testBrand(flags, brand), { op: "i32.or" }]),
    { op: "i32.eqz" },
    ...flags,
    { op: "i32.const", value: ~(bits | BRAND_NUMBER_BITS) },
    { op: "i32.and" },
    { op: "i32.or" },
    ...slotted.flatMap((type): NeutralInstr[] => [...object, { op: "object.is", type }, { op: "i32.or" }]),
  ];
};

const isTypedArray = (d: ProxyLinkOperands, object: readonly NeutralInstr[]): NeutralInstr[] =>
  testBrand(
    [...object, { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.flags }],
    REALM_BRAND.typedArray,
  );

/**
 * `(object, prototype) -> i32`: links the ordinary extensible object param 0 to param 1, a value of the proxy kind or
 * (#9722) a function. It answers 0 and links nothing where the object has internal slots, but (#9723) a wrapper: a
 * primitive reads and writes through its prototype (`throughProxyAbove`), and any other use of the wrapper itself stops
 * at `is-proxy`; and (#9757) a TypedArray, which stays an ordinary object (`inheritsFromProxy`).
 */
export function buildLinkProxyDefinition(
  d: ProxyLinkOperands & { readonly createNull: FuncHandle },
  slotted: SlottedTypes,
): Definition {
  const [object, blank] = [2, 3];
  const { nullPrototype } = ORDINARY_OBJECT_DESCRIPTOR_ENCODING;
  const read = (local: number, field: number): NeutralInstr[] => [
    get(local),
    { op: "record.get", type: d.objectTypeIdx, field },
  ];
  const asObject: NeutralInstr[] = [{ op: "value.to_object" }, { op: "object.as", type: d.objectTypeIdx }];
  const nullable = { kind: "ref_null", typeIdx: d.objectTypeIdx } as const;
  return {
    locals: [
      { name: "object", type: nullable },
      { name: "blank", type: nullable },
    ],
    body: [
      get(0),
      ...asObject,
      { op: "local.set", index: object },
      ...isTypedArray(d, [get(object)]),
      { op: "i32.eqz" },
      when([...hasSlots(d, slotted.promises, [get(object)]), when(answer(0))]),
      { op: "call", funcIdx: d.createNull },
      ...asObject,
      { op: "local.set", index: blank },
      get(object),
      ...Array.from({ length: d.slot }).flatMap((_, field): NeutralInstr[] =>
        field === OBJECT_FIELD.flags ? [{ op: "i32.const", value: BUILTIN_IDENTITY_ONLY_FLAG }] : read(blank, field),
      ),
      get(1),
      { op: "value.to_object" },
      { op: "object.as", type: COMPARABLE_OBJECT },
      { op: "record.new", type: d.linkTypeIdx },
      { op: "record.set", type: d.objectTypeIdx, field: OBJECT_FIELD.proto },
      get(object),
      ...read(object, OBJECT_FIELD.flags),
      { op: "i32.const", value: ~nullPrototype },
      { op: "i32.and" },
      { op: "record.set", type: d.objectTypeIdx, field: OBJECT_FIELD.flags },
      { op: "i32.const", value: 1 },
      { op: "global.set", index: d.linked },
      ...answer(1),
    ],
  };
}

/**
 * An i32: whether the walk from the externref in the local `value` along functions and ordinary objects meets a proxy. The
 * run-time abort where an object with internal slots does. (#9757) A TypedArray ends the walk, as its elements are its
 * own: it and its heirs are ordinary objects. `HasProperty` goes on at the proxy (`hasAboveTypedArray`), any other walk of
 * the realm aborts there.
 */
export function inheritsFromProxy(
  d: ProxyLinkOperands,
  slotted: SlottedTypes,
  value: number,
  cursor: number,
): NeutralInstr[] {
  const start: NeutralInstr[] = [get(value), { op: "value.to_object" }];
  return [
    { op: "global.get", index: d.linked },
    { op: "i32.eqz" },
    when(answer(0)),
    ...skipFunctions(d, value),
    ...start,
    { op: "object.is", type: d.objectTypeIdx },
    { op: "i32.eqz" },
    when(answer(0)),
    ...start,
    { op: "object.as", type: d.objectTypeIdx },
    { op: "local.set", index: cursor },
    {
      op: "loop",
      blockType: { kind: "empty" },
      body: [
        ...isTypedArray(d, [get(cursor)]),
        when(answer(0)),
        get(cursor),
        { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.proto },
        { op: "local.tee", index: cursor },
        { op: "object.is_null" },
        when(answer(0)),
        get(cursor),
        { op: "object.is", type: d.linkTypeIdx },
        { op: "i32.eqz" },
        { op: "br_if", depth: 0 },
      ],
    },
    ...hasSlots(d, [...slotted.wrappers, ...slotted.promises], [...start, { op: "object.as", type: d.objectTypeIdx }]),
    when([{ op: "unreachable" }]),
    { op: "i32.const", value: 1 },
  ];
}
