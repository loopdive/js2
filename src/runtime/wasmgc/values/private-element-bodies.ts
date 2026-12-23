// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8385) An object's [[PrivateElements]] (§10.1, §7.3.27 to §7.3.32): a list with one node per class evaluation whose
 * elements the object has, keyed by the identity of that class's record (`class-record.ts`), or for the static fields by
 * the class. (#8458) A node also holds the values of the class's private fields. A program that declares
 * private elements gives every ordinary object one field for the list; no other program has it. Only this module knows
 * the node's layout and where an object's list is.
 *
 * The list is no property: no property operation, extensibility or Proxy trap reads it, and a lookup never leaves the
 * object for its [[Prototype]]. It dies with the object, and its length is the number of classes the object was
 * initialized by, not of their elements.
 */
import type { LocalDef, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { CLOSURE_BAG_FIELD_IDX } from "./closure-layouts.js";
import type { NativeDeclaredType } from "./native-resource-declaration-types.js";
import { OBJECT_FIELD_COUNT, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { asOrdinaryObject } from "./ordinary-object-descriptor-common.js";
import { PROXY_FIELD } from "./proxy-realm-bodies.js";

type Definition = { readonly locals: LocalDef[]; readonly body: NeutralInstr[] };

/** The list's field of an ordinary object, after the {@link OBJECT_FIELD_COUNT} fields every program has. */
const LIST_FIELD = OBJECT_FIELD_COUNT;
const NODE_FIELD = { key: 0, fields: 1, next: 2 } as const;

export const createPrivateElementsDeclaration = (nodeKey: string, propMapKey: string): NativeDeclaredType => ({
  kind: "struct",
  name: "$PrivateElements",
  fields: [
    { name: "class", type: { kind: "eqref" }, mutable: false },
    // (#8458) The private fields by their index in the class, null until the first is added; one not yet added is null.
    { name: "fields", type: { kind: "ref_null", typeKey: propMapKey }, mutable: true },
    { name: "next", type: { kind: "ref_null", typeKey: nodeKey }, mutable: false },
  ],
});

export interface PrivateElementOperands {
  readonly nodeTypeIdx: number;
  readonly objectTypeIdx: number;
  /** A property's storage, which a private field's is too, and an array of them. */
  readonly propEntryTypeIdx: number;
  readonly propMapTypeIdx: number;
  /** The root type of every closure. */
  readonly closureRootTypeIdx: TypeHandle;
  /** Where the realm holds proxies: their carrier. */
  readonly proxyTypeIdx?: number;
}

const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });

/** The first params of every body that looks an object up. */
const [OBJECT, CLASS] = [0, 1] as const;
/** The locals of {@link findNode}, after a body's params. */
const nodeLocals = (params: number) => ({ value: params, holder: params + 1, node: params + 2 });
type NodeLocals = ReturnType<typeof nodeLocals>;
const localTypes = (d: PrivateElementOperands): LocalDef[] => [
  { name: "value", type: { kind: "anyref" } },
  { name: "holder", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
  { name: "node", type: { kind: "ref_null", typeIdx: d.nodeTypeIdx } },
];
const classKey = (): NeutralInstr[] => [
  get(CLASS),
  { op: "value.to_object" },
  { op: "object.as", type: COMPARABLE_OBJECT },
];
const nodeField = (d: PrivateElementOperands, { node }: NodeLocals, field: keyof typeof NODE_FIELD): NeutralInstr[] => [
  get(node),
  { op: "record.get", type: d.nodeTypeIdx, field: NODE_FIELD[field] },
];
const listOfHolder = (d: PrivateElementOperands, { holder }: NodeLocals): NeutralInstr[] => [
  get(holder),
  { op: "record.get", type: d.objectTypeIdx, field: LIST_FIELD },
];
const unlessNull = (value: NeutralInstr[], then: NeutralInstr[]): NeutralInstr[] => [
  ...value,
  { op: "object.is_null" },
  { op: "i32.eqz" },
  { op: "if", blockType: { kind: "empty" }, then },
];
const whereNull = (value: NeutralInstr[], then: NeutralInstr[]): NeutralInstr[] => [
  ...value,
  { op: "object.is_null" },
  { op: "if", blockType: { kind: "empty" }, then },
];
const answer = (value: number): NeutralInstr[] => [{ op: "i32.const", value }, { op: "return" }];

/**
 * The ordinary object that holds the list of `object`, null where that is no object: an ordinary object itself, and
 * for a function or a proxy the ordinary object its carrier holds.
 */
function holderOfObject(d: PrivateElementOperands, { value }: NodeLocals): NeutralInstr[] {
  const object: ValType = { kind: "ref_null", typeIdx: d.objectTypeIdx };
  /** `then` of the value where it is a `typeIdx`, else `otherwise`. */
  const where = (typeIdx: TypeHandle, then: NeutralInstr[], otherwise: NeutralInstr[]): NeutralInstr[] => [
    get(value),
    { op: "object.is", type: typeIdx },
    {
      op: "if",
      blockType: { kind: "val", type: object },
      then: [get(value), { op: "object.as", type: typeIdx }, ...then],
      else: otherwise,
    },
  ];
  const carried = (typeIdx: TypeHandle, fieldIdx: number, otherwise: NeutralInstr[]): NeutralInstr[] =>
    where(
      typeIdx,
      [{ op: "record.get", type: typeIdx, field: fieldIdx }, ...asOrdinaryObject(d.objectTypeIdx)],
      otherwise,
    );
  const none: NeutralInstr[] = [{ op: "object.null", type: d.objectTypeIdx }];
  const ofProxy = d.proxyTypeIdx === undefined ? none : carried(d.proxyTypeIdx, PROXY_FIELD.elements, none);
  return [
    get(OBJECT),
    { op: "value.to_object" },
    set(value),
    ...where(d.objectTypeIdx, [], carried(d.closureRootTypeIdx, CLOSURE_BAG_FIELD_IDX, ofProxy)),
  ];
}

/** Sets `holder`, and `node` to the holder's node of the class, null without one. */
const findNode = (d: PrivateElementOperands, at: NodeLocals): NeutralInstr[] => [
  ...holderOfObject(d, at),
  set(at.holder),
  ...unlessNull(
    [get(at.holder)],
    [
      ...listOfHolder(d, at),
      set(at.node),
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: unlessNull(
          [get(at.node)],
          [
            ...nodeField(d, at, "key"),
            ...classKey(),
            { op: "object.same" },
            { op: "i32.eqz" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [...nodeField(d, at, "next"), set(at.node), { op: "br", depth: 2 }],
            },
          ],
        ),
      },
    ],
  ),
];

/** Sets `node` to a new node of the class at the head of the holder's list. */
const addNode = (d: PrivateElementOperands, at: NodeLocals): NeutralInstr[] => [
  get(at.holder),
  ...classKey(),
  { op: "object.null", type: d.propMapTypeIdx },
  ...listOfHolder(d, at),
  { op: "record.new", type: d.nodeTypeIdx },
  { op: "local.tee", index: at.node },
  { op: "record.set", type: d.objectTypeIdx, field: LIST_FIELD },
];

/** `(value, class) -> i32`: whether `value` is an object with a node of that class evaluation. */
export function buildPrivateElementsFindDefinition(d: PrivateElementOperands): Definition {
  const at = nodeLocals(2);
  return {
    locals: localTypes(d),
    body: [...findNode(d, at), get(at.node), { op: "object.is_null" }, { op: "i32.eqz" }],
  };
}

/** `(object, class) -> i32`: gives the object a node of that class evaluation; 0 where it has one. */
export function buildPrivateElementsAddDefinition(d: PrivateElementOperands): Definition {
  const at = nodeLocals(2);
  return {
    locals: localTypes(d),
    body: [
      ...findNode(d, at),
      ...unlessNull([get(at.node)], answer(0)),
      ...addNode(d, at),
      { op: "i32.const", value: 1 },
    ],
  };
}

/** (#8458) The private field at `index` of the node's fields, null while it is not added. */
const fieldAt = (d: PrivateElementOperands, at: NodeLocals, index: number): NeutralInstr[] => [
  ...nodeField(d, at, "fields"),
  get(index),
  { op: "sequence.get", type: d.propMapTypeIdx },
];

/** `(value, class, index) -> externref`: the private field at `index` that `value` has of that class, null without it. */
export function buildPrivateFieldFindDefinition(d: PrivateElementOperands): Definition {
  const INDEX = 2;
  const at = nodeLocals(3);
  const none: NeutralInstr[] = [{ op: "value.null" }, { op: "return" }];
  return {
    locals: localTypes(d),
    body: [
      ...findNode(d, at),
      ...whereNull([get(at.node)], none),
      ...whereNull(nodeField(d, at, "fields"), none),
      ...fieldAt(d, at, INDEX),
      { op: "value.from_object" },
    ],
  };
}

/**
 * `(object, class, index, count, value) -> i32`: PrivateFieldAdd (§7.3.28) of the private field at `index` of the
 * `count` the class has at that placement; 0 where the object has it.
 */
export function buildPrivateFieldAddDefinition(d: PrivateElementOperands): Definition {
  const [INDEX, COUNT, VALUE] = [2, 3, 4] as const;
  const at = nodeLocals(5);
  const none: NeutralInstr = { op: "object.null", type: COMPARABLE_OBJECT };
  return {
    locals: localTypes(d),
    body: [
      ...findNode(d, at),
      ...whereNull([get(at.node)], addNode(d, at)),
      ...whereNull(nodeField(d, at, "fields"), [
        get(at.node),
        get(COUNT),
        { op: "sequence.new_default", type: d.propMapTypeIdx },
        { op: "record.set", type: d.nodeTypeIdx, field: NODE_FIELD.fields },
      ]),
      ...unlessNull(fieldAt(d, at, INDEX), answer(0)),
      ...nodeField(d, at, "fields"),
      get(INDEX),
      none,
      get(VALUE),
      { op: "value.to_object" },
      { op: "i32.const", value: 0 },
      { op: "i32.const", value: 0 },
      none,
      none,
      { op: "record.new", type: d.propEntryTypeIdx },
      { op: "sequence.set", type: d.propMapTypeIdx },
      { op: "i32.const", value: 1 },
    ],
  };
}

const foundField = (d: PrivateElementOperands): NeutralInstr[] => [
  get(0),
  { op: "value.to_object" },
  { op: "object.as", type: d.propEntryTypeIdx },
];

/** `(field) -> externref`: the value of a private field that `private-field-find` answered. */
export const buildPrivateFieldReadDefinition = (d: PrivateElementOperands): Definition => ({
  locals: [],
  body: [
    ...foundField(d),
    { op: "record.get", type: d.propEntryTypeIdx, field: PROP_ENTRY_FIELD.value },
    { op: "value.from_object" },
  ],
});

/** `(field, value)`: writes it. */
export const buildPrivateFieldWriteDefinition = (d: PrivateElementOperands): Definition => ({
  locals: [],
  body: [
    ...foundField(d),
    get(1),
    { op: "value.to_object" },
    { op: "record.set", type: d.propEntryTypeIdx, field: PROP_ENTRY_FIELD.value },
  ],
});
