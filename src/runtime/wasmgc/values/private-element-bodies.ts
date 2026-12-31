// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8385) An object's [[PrivateElements]] (§10.1, §7.3.27 to §7.3.32): a list with one node per class evaluation whose
 * elements the object has, keyed by the identity of that class's record (`class-record.ts`), or for the static fields by
 * the class. (#8458) A node also holds the values of the class's private fields. A program that declares
 * private elements gives every ordinary object one field for the list; no other program has it. Only this module knows
 * the node's layout and where an object's list is.
 *
 * The list is no property: no property operation or Proxy trap reads it, and a lookup never leaves the
 * object for its [[Prototype]]. It dies with the object, and its length is the number of classes the object was
 * initialized by, not of their elements.
 */
import type { LocalDef } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { NativeDeclaredType } from "./native-resource-declaration-types.js";
import { holderOfObject, type ObjectHolderOperands } from "./object-holder-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING } from "./ordinary-object-descriptor-common.js";

type Definition = { readonly locals: LocalDef[]; readonly body: NeutralInstr[] };

export const PRIVATE_NODE_FIELD = { key: 0, fields: 1, next: 2 } as const;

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

export interface PrivateElementOperands extends ObjectHolderOperands {
  readonly nodeTypeIdx: number;
  /** The index of the list's field of an ordinary object. */
  readonly listField: number;
  /** A property's storage, which a private field's is too, and an array of them. */
  readonly propEntryTypeIdx: number;
  readonly propMapTypeIdx: number;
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
const nodeField = (
  d: PrivateElementOperands,
  { node }: NodeLocals,
  field: keyof typeof PRIVATE_NODE_FIELD,
): NeutralInstr[] => [get(node), { op: "record.get", type: d.nodeTypeIdx, field: PRIVATE_NODE_FIELD[field] }];
const listOfHolder = (d: PrivateElementOperands, { holder }: NodeLocals): NeutralInstr[] => [
  get(holder),
  { op: "record.get", type: d.objectTypeIdx, field: d.listField },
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

/** Sets `holder`, and `node` to the holder's node of the class, null without one. */
const findNode = (d: PrivateElementOperands, at: NodeLocals, visit: NeutralInstr[] = []): NeutralInstr[] => [
  ...holderOfObject(d, [get(OBJECT)], at.value),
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
            ...visit,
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
  { op: "record.set", type: d.objectTypeIdx, field: d.listField },
];

/** `(value, class) -> i32`: whether `value` is an object with a node of that class evaluation. */
export function buildPrivateElementsFindDefinition(d: PrivateElementOperands): Definition {
  const at = nodeLocals(2);
  return {
    locals: localTypes(d),
    body: [...findNode(d, at), get(at.node), { op: "object.is_null" }, { op: "i32.eqz" }],
  };
}

/** (#9046) Answers 0 for an object that is not extensible, which takes no private element (§7.3.28, §7.3.29). */
const unlessExtensible = (d: PrivateElementOperands, { holder }: NodeLocals): NeutralInstr[] => [
  get(holder),
  { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.flags },
  { op: "i32.const", value: ORDINARY_OBJECT_DESCRIPTOR_ENCODING.nonExtensible },
  { op: "i32.and" },
  { op: "if", blockType: { kind: "empty" }, then: answer(0) },
];

/** `(object, class) -> i32`: gives the object a node of that class evaluation; 0 where it has one or is not extensible. */
export function buildPrivateElementsAddDefinition(d: PrivateElementOperands): Definition {
  const at = nodeLocals(2);
  return {
    locals: localTypes(d),
    body: [
      ...findNode(d, at),
      ...unlessExtensible(d, at),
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
 * `count` the class has at that placement; 0 where the object has it or is not extensible.
 */
export function buildPrivateFieldAddDefinition(d: PrivateElementOperands): Definition {
  const [INDEX, COUNT, VALUE] = [2, 3, 4] as const;
  const at = nodeLocals(5);
  const occupied = at.node + 1;
  const noteStore: NeutralInstr[] = [
    ...nodeField(d, at, "key"),
    { op: "object.is", type: d.propEntryTypeIdx },
    get(occupied),
    { op: "i32.or" },
    set(occupied),
  ];
  const none: NeutralInstr = { op: "object.null", type: COMPARABLE_OBJECT };
  return {
    locals: [...localTypes(d), { name: "weakStore", type: { kind: "i32" } }],
    body: [
      ...findNode(d, at, noteStore),
      // A weak entry is keyed by a private field record, which no source class can be.
      // It may be installed on a frozen holder. Symbols have no holder and keep their old storage.
      get(CLASS),
      { op: "value.to_object" },
      { op: "object.is", type: d.propEntryTypeIdx },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          ...whereNull([get(at.holder)], answer(0)),
          // A local token holds JS undefined. It may coexist with class fields, but a second store
          // on a long-lived key stays with its map. Permanent startup tokens have a null reference.
          get(occupied),
          {
            op: "if",
            blockType: { kind: "empty" },
            then: unlessNull(
              [...foundField(d, CLASS), { op: "record.get", type: d.propEntryTypeIdx, field: PROP_ENTRY_FIELD.value }],
              answer(0),
            ),
          },
        ],
        else: unlessExtensible(d, at),
      },
      ...whereNull([get(at.node)], addNode(d, at)),
      ...whereNull(nodeField(d, at, "fields"), [
        get(at.node),
        get(COUNT),
        { op: "sequence.new_default", type: d.propMapTypeIdx },
        { op: "record.set", type: d.nodeTypeIdx, field: PRIVATE_NODE_FIELD.fields },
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

const foundField = (d: PrivateElementOperands, index = 0): NeutralInstr[] => [
  get(index),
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
