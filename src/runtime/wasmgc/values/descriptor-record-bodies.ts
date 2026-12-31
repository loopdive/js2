// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O1) The Property Descriptor record between a descriptor object and the realm's descriptor pack:
 * ToPropertyDescriptor (§6.2.6.5), FromPropertyDescriptor (§6.2.6.4) and DefinePropertyOrThrow (§7.3.8). The record is
 * the pack's own encoding (`ORDINARY_OBJECT_DESCRIPTOR_ENCODING`): one word of attribute values and presence bits,
 * beside the value, getter and setter. Every read and define goes through the kernel's roles, which serve ordinary
 * and function objects alike (`bag`), so the define logic stays the pack's ValidateAndApplyPropertyDescriptor.
 */
import type { FuncHandle, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { buildClosureUndefinedTest } from "./closure-receiver-bodies.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { abortOnProxy, type ProxyOperand } from "./proxy-realm-bodies.js";
import { stopUnlessKnown, type SourceObjectDefinition } from "./source-object-bodies.js";

export interface DescriptorRecordOperands extends ProxyOperand {
  readonly objectTypeIdx: TypeHandle;
  readonly errorTypeIdx: TypeHandle;
  readonly anyValueTypeIdx: TypeHandle;
  readonly boxedBooleanTypeIdx: TypeHandle;
  /** The kernel's roles: the function-object test, HasProperty, [[Get]] and the two defines over `bag`. */
  readonly match: FuncHandle;
  readonly has: FuncHandle;
  readonly get: FuncHandle;
  readonly defineData: FuncHandle;
  readonly defineAccessor: FuncHandle;
  readonly undefinedValue: readonly NeutralInstr[];
  /** The externref of a realm string literal. */
  readonly key: (text: string) => NeutralInstr[];
  /** A thrown TypeError with `message`, under the program's exception tag. */
  readonly typeError: (message: string) => NeutralInstr[];
}

const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const call = (funcIdx: FuncHandle): PlainInstr => ({ op: "call", funcIdx });
const when = (then: NeutralInstr[]): NeutralInstr => ({ op: "if", blockType: { kind: "empty" }, then });

/** Whether the carrier in `local` is an object the kernel's roles serve: an ordinary object or a function object. */
function isServedObject(d: DescriptorRecordOperands, local: number): NeutralInstr[] {
  return [
    get(local),
    call(d.match),
    get(local),
    { op: "value.to_object" },
    { op: "object.is", type: d.objectTypeIdx },
    { op: "i32.or" },
  ];
}

/**
 * [[Get]] of a present `key` on the served object in `object` into `result`. (#7354 O2) A getter runs (the kernel
 * calls it with `object` as the receiver), so the status is "present"; the kernel's other statuses (absent, unknown
 * carrier) cannot occur for a key just found present on a served object.
 */
export function getField(
  d: DescriptorRecordOperands,
  object: number,
  key: NeutralInstr[],
  result: number,
): NeutralInstr[] {
  return [get(object), ...key, get(object), call(d.get), set(result), { op: "drop" }];
}

/** The TypeError messages of ToPropertyDescriptor (V8's, without the offending value). */
const DESCRIPTOR_RECORD_MESSAGES = {
  notObject: "Property description must be an object",
  getter: "Getter must be a function",
  setter: "Setter must be a function",
  mixed: "Invalid property descriptor. Cannot both specify accessors and a value or writable attribute",
} as const;

/** The six fields in the specification's order, each with its presence bit and, for a Boolean field, its value bit. */
const FIELDS = [
  { name: "enumerable", present: flags.enumerableSpecified, flag: flags.enumerable },
  { name: "configurable", present: flags.configurableSpecified, flag: flags.configurable },
  { name: "value", present: flags.hasValue, slot: "value" },
  { name: "writable", present: flags.writableSpecified, flag: flags.writable },
  { name: "get", present: flags.getterSpecified, slot: "getter", accessor: "getter" },
  { name: "set", present: flags.setterSpecified, slot: "setter", accessor: "setter" },
] as const;

/** The realm string literals the record's bodies read: the field names and the TypeError messages. */
export const DESCRIPTOR_RECORD_LITERALS: readonly string[] = [
  ...FIELDS.map((row) => row.name),
  ...Object.values(DESCRIPTOR_RECORD_MESSAGES),
];

/**
 * ToPropertyDescriptor(attributes) -> (word, value, get, set). A non-object is a TypeError; the realm's error object
 * (whose properties the kernel does not serve) is the run-time abort. Each present field is read once (HasProperty,
 * then Get); a flag is its value's ToBoolean (`toBoolean`); `get` / `set` must be callable (`isCallable`) or
 * `undefined`; accessor and data fields together are a TypeError.
 */
export function buildToPropertyDescriptorDefinition(
  d: DescriptorRecordOperands,
  toBoolean: FuncHandle,
  isCallable: FuncHandle,
): SourceObjectDefinition {
  const record = descriptorRecordLocals(1);
  const [word, value, getter, setter] = record.slots as [number, number, number, number];
  const [field, status] = [5, 6];
  const slots = { value, getter, setter };
  const addBit = (bit: number): NeutralInstr[] => [get(word), n(bit), { op: "i32.or" }, set(word)];
  const readField = (row: (typeof FIELDS)[number]): NeutralInstr[] => {
    const use: NeutralInstr[] =
      "flag" in row
        ? [get(field), call(toBoolean), when(addBit(row.flag))]
        : "accessor" in row
          ? [
              get(field),
              call(isCallable),
              ...buildClosureUndefinedTest(field, d.anyValueTypeIdx),
              { op: "i32.or" },
              { op: "i32.eqz" },
              when(d.typeError(DESCRIPTOR_RECORD_MESSAGES[row.accessor])),
              get(field),
              set(slots[row.slot]),
            ]
          : [get(field), set(slots[row.slot])];
    return [
      get(0),
      ...d.key(row.name),
      call(d.has),
      // (#9795) A function's prototype may be a proxy, which the kernel does not ask.
      ...(d.proxyTypeIdx === undefined ? [] : stopUnlessKnown(status)),
      n(1),
      { op: "i32.eq" },
      when([...addBit(row.present), ...getField(d, 0, d.key(row.name), field), ...use]),
    ];
  };
  const bits = (mask: number): NeutralInstr[] => [get(word), n(mask), { op: "i32.and" }, n(0), { op: "i32.ne" }];
  return {
    locals: [
      ...record.locals,
      { name: "field", type: { kind: "externref" } },
      { name: "status", type: { kind: "i32" } },
    ],
    body: [
      ...isServedObject(d, 0),
      { op: "i32.eqz" },
      when([
        get(0),
        { op: "value.to_object" },
        { op: "object.is", type: d.errorTypeIdx },
        when([{ op: "unreachable" }]),
        ...abortOnProxy(d, 0),
        ...d.typeError(DESCRIPTOR_RECORD_MESSAGES.notObject),
      ]),
      ...FIELDS.flatMap(readField),
      ...bits(flags.getterSpecified | flags.setterSpecified),
      ...bits(flags.hasValue | flags.writableSpecified),
      { op: "i32.and" },
      when(d.typeError(DESCRIPTOR_RECORD_MESSAGES.mixed)),
      ...record.slots.map(get),
    ],
  };
}

/** The four locals (word, value, getter, setter) a record occupies from `first` on. */
export function descriptorRecordLocals(first: number): { readonly locals: LocalDef[]; readonly slots: number[] } {
  return {
    locals: [
      { name: "word", type: { kind: "i32" } },
      ...["value", "getter", "setter"].map((name): LocalDef => ({ name, type: { kind: "externref" } })),
    ],
    slots: [first, first + 1, first + 2, first + 3],
  };
}

/** Pop a record (word, value, get, set) off the stack into its four `slots`. */
export function storeDescriptorRecord(slots: readonly number[]): NeutralInstr[] {
  return [...slots].reverse().map(set);
}

/**
 * DefinePropertyOrThrow(target, key, record): an accessor record (a getter or setter present) is the pack's accessor
 * define, any other (data or generic) its data define, which keeps an accessor for a generic record. A rejection is
 * the pack's TypeError.
 */
export function definePropertyOrThrow(
  d: DescriptorRecordOperands,
  target: NeutralInstr[],
  key: NeutralInstr[],
  [word, value, getter, setter]: readonly number[],
): NeutralInstr[] {
  const flagsWord: NeutralInstr[] = [get(word!), { op: "f64.convert_i32_u" }];
  return [
    get(word!),
    n(flags.getterSpecified | flags.setterSpecified),
    { op: "i32.and" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [...target, ...key, get(getter!), get(setter!), ...flagsWord, call(d.defineAccessor), { op: "drop" }],
      else: [...target, ...key, get(value!), ...flagsWord, call(d.defineData), { op: "drop" }],
    },
  ];
}

/**
 * FromPropertyDescriptor of the own property the kernel's `ownDescriptor` left in `[entryFlags, value, getter,
 * setter]`, onto the fresh ordinary object in `result`: `value` and `writable`, or `get` and `set` (an absent half is
 * `undefined`), then `enumerable` and `configurable`, each an enumerable, writable, configurable data property.
 */
export function fromPropertyDescriptor(
  d: DescriptorRecordOperands,
  defineOwn: (name: string, value: NeutralInstr[]) => NeutralInstr[],
  [entryFlags, value, getter, setter]: readonly number[],
): NeutralInstr[] {
  const flag = (bit: number) => booleanOfBit(d, entryFlags!, bit);
  const half = (local: number): NeutralInstr[] => [
    get(local),
    { op: "object.is_null" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: [...d.undefinedValue],
      else: [get(local)],
    },
  ];
  return [
    get(entryFlags!),
    n(flags.accessor),
    { op: "i32.and" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [...defineOwn("get", half(getter!)), ...defineOwn("set", half(setter!))],
      else: [...defineOwn("value", [get(value!)]), ...defineOwn("writable", flag(flags.writable))],
    },
    ...defineOwn("enumerable", flag(flags.enumerable)),
    ...defineOwn("configurable", flag(flags.configurable)),
  ];
}

/** The boxed Boolean of the bit `bit` of the word in `word`. */
function booleanOfBit(d: DescriptorRecordOperands, word: number, bit: number): NeutralInstr[] {
  return [
    get(word),
    n(bit),
    { op: "i32.and" },
    n(0),
    { op: "i32.ne" },
    { op: "record.new", type: d.boxedBooleanTypeIdx },
    { op: "value.from_object" },
  ];
}

/** FromPropertyDescriptor's fields (§6.2.6.4) in its order. */
const FROM_DESCRIPTOR_FIELDS = ["value", "writable", "get", "set", "enumerable", "configurable"].map(
  (name) => FIELDS.find((row) => row.name === name)!,
);

/**
 * (#8166) FromPropertyDescriptor of the record (word, value, get, set) in `slots`, which may lack fields (a
 * ToPropertyDescriptor's): each field the record has, in §6.2.6.4's order, through `defineOwn`.
 */
export function fromDescriptorRecord(
  d: DescriptorRecordOperands,
  defineOwn: (name: string, value: NeutralInstr[]) => NeutralInstr[],
  slots: readonly number[],
): NeutralInstr[] {
  const [word, value, getter, setter] = slots as [number, number, number, number];
  const locals = { value, getter, setter };
  return FROM_DESCRIPTOR_FIELDS.flatMap((row) => [
    get(word),
    n(row.present),
    { op: "i32.and" },
    when(defineOwn(row.name, "flag" in row ? booleanOfBit(d, word, row.flag) : [get(locals[row.slot])])),
  ]);
}
