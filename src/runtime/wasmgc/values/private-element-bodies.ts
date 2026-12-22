// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8385) An object's [[PrivateElements]] (§10.1, §7.3.27 to §7.3.32): a list with one node per class evaluation whose
 * elements the object has, keyed by the identity of that class's record (`class-record.ts`). A program that declares
 * private elements gives every ordinary object one field for the list; no other program has it. Only this module knows
 * the node's layout and where an object's list is.
 *
 * The list is no property: no property operation, extensibility or Proxy trap reads it, and a lookup never leaves the
 * object for its [[Prototype]]. It dies with the object, and its length is the number of classes the object was
 * initialized by, not of their elements.
 */
import type { Instr, LocalDef, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import { CLOSURE_BAG_FIELD_IDX } from "./closure-layouts.js";
import type { NativeDeclaredType } from "./native-resource-declaration-types.js";
import { OBJECT_FIELD_COUNT } from "./object-layouts.js";
import { asOrdinaryObject } from "./ordinary-object-descriptor-common.js";
import { EQ_HEAP_TYPE } from "./prototype-receiver-bodies.js";
import { PROXY_FIELD } from "./proxy-realm-bodies.js";

type Definition = { readonly locals: LocalDef[]; readonly body: Instr[] };

/** The list's field of an ordinary object, after the {@link OBJECT_FIELD_COUNT} fields every program has. */
const LIST_FIELD = OBJECT_FIELD_COUNT;
const NODE_FIELD = { key: 0, next: 1 } as const;

export const createPrivateElementsDeclaration = (nodeKey: string): NativeDeclaredType => ({
  kind: "struct",
  name: "$PrivateElements",
  fields: [
    { name: "class", type: { kind: "eqref" }, mutable: false },
    { name: "next", type: { kind: "ref_null", typeKey: nodeKey }, mutable: false },
  ],
});

export interface PrivateElementOperands {
  readonly nodeTypeIdx: number;
  readonly objectTypeIdx: number;
  /** The root type of every closure. */
  readonly closureRootTypeIdx: TypeHandle;
  /** Where the realm holds proxies: their carrier. */
  readonly proxyTypeIdx?: number;
}

const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });

/** The params and locals of both bodies. */
const [CLASS_RECORD, VALUE, HOLDER, NODE] = [1, 2, 3, 4] as const;
const locals = (d: PrivateElementOperands): LocalDef[] => [
  { name: "value", type: { kind: "anyref" } },
  { name: "holder", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
  { name: "node", type: { kind: "ref_null", typeIdx: d.nodeTypeIdx } },
];
const classRecord = (): Instr[] => [
  get(CLASS_RECORD),
  { op: "any.convert_extern" },
  { op: "ref.cast", typeIdx: EQ_HEAP_TYPE },
];
const listOfHolder = (d: PrivateElementOperands): Instr[] => [
  get(HOLDER),
  { op: "struct.get", typeIdx: d.objectTypeIdx, fieldIdx: LIST_FIELD },
];

/**
 * The ordinary object that holds the list of the object in param 0, null where the param is no object: an ordinary
 * object itself, and for a function or a proxy the ordinary object its carrier holds.
 */
function holder(d: PrivateElementOperands): Instr[] {
  const object: ValType = { kind: "ref_null", typeIdx: d.objectTypeIdx };
  /** `then` of the value where it is a `typeIdx`, else `otherwise`. */
  const where = (typeIdx: TypeHandle, then: Instr[], otherwise: Instr[]): Instr[] => [
    get(VALUE),
    { op: "ref.test", typeIdx },
    {
      op: "if",
      blockType: { kind: "val", type: object },
      then: [get(VALUE), { op: "ref.cast", typeIdx }, ...then],
      else: otherwise,
    },
  ];
  const carried = (typeIdx: TypeHandle, fieldIdx: number, otherwise: Instr[]): Instr[] =>
    where(typeIdx, [{ op: "struct.get", typeIdx, fieldIdx }, ...asOrdinaryObject(d.objectTypeIdx)], otherwise);
  const none: Instr[] = [{ op: "ref.null", typeIdx: d.objectTypeIdx }];
  const ofProxy = d.proxyTypeIdx === undefined ? none : carried(d.proxyTypeIdx, PROXY_FIELD.elements, none);
  return [
    get(0),
    { op: "any.convert_extern" },
    set(VALUE),
    ...where(d.objectTypeIdx, [], carried(d.closureRootTypeIdx, CLOSURE_BAG_FIELD_IDX, ofProxy)),
  ];
}

/** Returns `found` from the function where the holder's list has a node of the class record. */
const returnIfListed = (d: PrivateElementOperands, found: number): Instr[] => [
  ...listOfHolder(d),
  set(NODE),
  {
    op: "block",
    blockType: { kind: "empty" },
    body: [
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          get(NODE),
          { op: "ref.is_null" },
          { op: "br_if", depth: 1 },
          get(NODE),
          { op: "struct.get", typeIdx: d.nodeTypeIdx, fieldIdx: NODE_FIELD.key },
          ...classRecord(),
          { op: "ref.eq" },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [{ op: "i32.const", value: found }, { op: "return" }],
          },
          get(NODE),
          { op: "struct.get", typeIdx: d.nodeTypeIdx, fieldIdx: NODE_FIELD.next },
          set(NODE),
          { op: "br", depth: 0 },
        ],
      },
    ],
  },
];

/** `(value, class record) -> i32`: whether `value` is an object that has the elements of that class evaluation. */
export const buildPrivateElementsFindDefinition = (d: PrivateElementOperands): Definition => ({
  locals: locals(d),
  body: [
    ...holder(d),
    { op: "local.tee", index: HOLDER },
    { op: "ref.is_null" },
    { op: "if", blockType: { kind: "empty" }, then: [{ op: "i32.const", value: 0 }, { op: "return" }] },
    ...returnIfListed(d, 1),
    { op: "i32.const", value: 0 },
  ],
});

/** `(object, class record) -> i32`: gives the object the elements of that class evaluation; 0 where it has them. */
export const buildPrivateElementsAddDefinition = (d: PrivateElementOperands): Definition => ({
  locals: locals(d),
  body: [
    ...holder(d),
    set(HOLDER),
    ...returnIfListed(d, 0),
    get(HOLDER),
    ...classRecord(),
    ...listOfHolder(d),
    { op: "struct.new", typeIdx: d.nodeTypeIdx },
    { op: "struct.set", typeIdx: d.objectTypeIdx, fieldIdx: LIST_FIELD },
    { op: "i32.const", value: 1 },
  ],
});
