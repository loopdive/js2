// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9401) An object whose prototype became a proxy. A record's link holds an ordinary object alone, so it holds a stand-in
 * (`$ProxyLink`) that keeps the proxy in its slot. (#9722) A function as the prototype takes the proxy's place there.
 * Such an object, and each one that inherits from it, is a value of the
 * proxy kind from then on: `is-proxy`, `proxy-target` and `proxy-link` answer it as they do one that `create-linked` made,
 * but that it holds its own properties itself. A realm body that gets one as an ordinary object finds the proxy where it
 * goes on to the prototype (`entryLink`), and aborts there, as `is-proxy` does for an object with internal slots; the
 * stand-in's mark and its unresolved null link keep the quicker walks away.
 */
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { BRAND_NUMBER_BITS, REALM_BRAND } from "../../../shared/contracts/realm-brands.js";
import { BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING, brandNumber } from "./ordinary-object-descriptor-common.js";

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
  /** The global that is 1 once an object was linked to a proxy: `is-proxy` walks no prototypes before. */
  readonly linked: number;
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

/** The types whose objects have internal slots and no brand. */
export interface SlottedTypes {
  readonly wrappers: readonly number[];
  readonly promises: readonly number[];
}

/** The keyed collections' brands, whose numbers follow each other: `requireBrand` finds them on a value of the proxy kind. */
const COLLECTIONS = { first: REALM_BRAND.Map, last: REALM_BRAND.WeakSet };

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
  const harmless =
    nonExtensible | sealed | frozen | nullPrototype | arrayExotic | REALM_BRAND.arguments | BRAND_NUMBER_BITS;
  const flags: NeutralInstr[] = [...object, { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.flags }];
  return [
    ...flags,
    { op: "i32.const", value: ~harmless },
    { op: "i32.and" },
    // A numbered brand, and none of the collections'.
    { op: "i32.const", value: 0 },
    ...brandNumber(flags),
    { op: "i32.const", value: COLLECTIONS.first },
    { op: "i32.sub" },
    { op: "i32.const", value: COLLECTIONS.last - COLLECTIONS.first },
    { op: "i32.gt_u" },
    ...brandNumber(flags),
    { op: "i32.eqz" },
    { op: "select" },
    { op: "i32.or" },
    ...slotted.flatMap((type): NeutralInstr[] => [...object, { op: "object.is", type }, { op: "i32.or" }]),
  ];
};

/**
 * `(object, prototype) -> i32`: links the ordinary extensible object param 0 to param 1, a value of the proxy kind or
 * (#9722) a function. It answers 0 and links nothing where the object has internal slots, but (#9723) a wrapper: a
 * primitive writes through its prototype (`primitiveSet`), and any other use of the wrapper itself stops at `is-proxy`.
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
      ...hasSlots(d, slotted.promises, [get(object)]),
      when(answer(0)),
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
 * An i32: whether the walk from the externref in the local `value` along ordinary objects meets a proxy. The run-time
 * abort where an object with internal slots does.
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
