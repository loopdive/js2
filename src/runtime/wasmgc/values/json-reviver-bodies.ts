// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { CREATE_DATA_PROPERTY as DATA } from "./source-object-bodies.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags, ifArrayBrand } from "./ordinary-object-descriptor-common.js";
import { kernelGetInto } from "./kernel-get-body.js";
import { abortOnProxy, type ProxyOperand } from "./proxy-realm-bodies.js";
import { OWN_ELEMENT } from "./realm-typed-array-access.js";
import type { BuiltinFunctionPrototypeOperands as Runtime } from "./builtin-function-prototype-bodies.js";

const ext: ValType = { kind: "externref" },
  i32: ValType = { kind: "i32" };
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const c = (value: number): PlainInstr => ({ op: "i32.const", value });
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const iff = (then: NeutralInstr[], otherwise?: NeutralInstr[]): NeutralInstr => ({
  op: "if",
  blockType: { kind: "empty" },
  then,
  ...(otherwise && { else: otherwise }),
});
const drop: NeutralInstr = { op: "drop" },
  toAny: NeutralInstr = { op: "value.to_object" },
  toExtern: NeutralInstr = { op: "value.from_object" },
  absent: NeutralInstr = { op: "value.null" };
const num = (value: number): PlainInstr => ({ op: "f64.const", value });
const loc = (name: string, type: ValType = ext): LocalDef => ({ name, type });
type Body = { locals: LocalDef[]; body: NeutralInstr[] };

const field = (record: number, local: number, index: number): NeutralInstr[] => [
  get(local),
  toAny,
  { op: "object.as", type: record },
  { op: "record.get", type: record, field: index },
];
const isRecord = (record: number, local: number): NeutralInstr[] => [
  get(local),
  toAny,
  { op: "object.is", type: record },
];
const define = (k: Runtime, object: NeutralInstr[], key: NeutralInstr[], value: NeutralInstr[]): NeutralInstr[] => [
  ...object,
  ...key,
  ...value,
  num(DATA),
  call(k.defineDataBody),
  drop,
];

export function createJsonContainer(create: NeutralInstr[], record: number, k: Runtime): Body {
  return {
    locals: [loc("value")],
    body: [
      ...create,
      set(1),
      get(0),
      iff([get(1), call(k.createNull), absent, { op: "record.new", type: record }, toExtern, { op: "return" }]),
      get(1),
    ],
  };
}

/** Unwrap a captured parent and child into their actual values, retaining the child's complete parse record.
 * The key is stable, including repeated object keys and "__proto__". */
export function unwrapJsonMember(
  record: number,
  k: Runtime,
  parent: number,
  child: number,
  key: NeutralInstr[],
): NeutralInstr[] {
  return [
    ...isRecord(record, parent),
    iff([
      ...define(k, field(record, parent, 1), key, [get(child)]),
      ...field(record, parent, 0),
      set(parent),
      ...field(record, child, 0),
      set(child),
    ]),
  ];
}

export interface ReviverBodies extends ProxyOperand {
  readonly k: Runtime;
  readonly record: number;
  readonly create: number;
  readonly read: number;
  readonly names: number;
  readonly walk: number;
  readonly apply: number;
  readonly invoke: number;
  readonly unboxNumber: number;
  readonly indexKey: number;
  readonly arrayDefine: number;
  readonly deleteOwn: number;
  readonly ownDescriptor: number;
  readonly isExtensible: number;
  /** (#8902) Where the realm holds TypedArrays: [[GetOwnProperty]] of an element (`buildOwnElementDefinition`). */
  readonly ownElement?: number;
}
const isObject = (b: ReviverBodies, local: number): NeutralInstr[] => [
  get(local),
  toAny,
  { op: "object.is", type: b.k.objectTypeIdx },
  get(local),
  toAny,
  { op: "object.is", type: b.k.rootTypeIdx },
  { op: "i32.or" },
];
const arrayTest = (b: ReviverBodies, local: number, yes: NeutralInstr[], no: NeutralInstr[]): NeutralInstr[] => [
  get(local),
  toAny,
  { op: "object.is", type: b.k.objectTypeIdx },
  iff(ifArrayBrand(b.k.objectTypeIdx, [get(local)], { kind: "empty" }, yes, no), no),
];

/** Get(holder, key) into `value`, the holder no proxy. */
function readMember(b: ReviverBodies, holder: number, key: number, value: number): NeutralInstr[] {
  const ordinary = kernelGetInto(b.read, [get(holder), get(key), get(holder)], value);
  if (b.ownElement === undefined) return ordinary;
  const isOrdinary: NeutralInstr[] = [c(OWN_ELEMENT.ordinary), { op: "i32.eq" }];
  return [get(holder), get(key), call(b.ownElement), set(value), ...isOrdinary, iff(ordinary)];
}

/** CreateDataProperty returns false for nonconfigurable slots or a nonextensible
 * receiver. Internalize ignores that Boolean, while accessors' abrupt completions propagate. */
function applyRevived(b: ReviverBodies): Body {
  const owner = 0,
    key = 1,
    value = 2,
    word = 3;
  const ordinary = define(b.k, [get(owner), call(b.k.bag)], [get(key)], [get(value)]);
  return {
    locals: [loc("flags", i32)],
    body: [
      get(value),
      { op: "global.get", index: b.k.undefinedGlobal },
      toExtern,
      call(b.k.sameValue),
      iff([get(owner), get(key), call(b.deleteOwn), drop, { op: "return" }]),
      get(owner),
      get(key),
      call(b.ownDescriptor),
      drop,
      drop,
      drop,
      set(word),
      iff(
        [get(word), c(flags.configurable), { op: "i32.and" }, { op: "i32.eqz" }, iff([{ op: "return" }])],
        [
          get(owner),
          call(b.isExtensible),
          { op: "i32.eqz" },
          iff([{ op: "return" }]),
          // An element that a callback's detach took away stays absent.
          ...(b.ownElement === undefined
            ? []
            : [
                get(owner),
                get(key),
                call(b.ownElement),
                drop,
                c(OWN_ELEMENT.absent),
                { op: "i32.eq" } as const,
                iff([{ op: "return" }]),
              ]),
        ],
      ),
      ...arrayTest(
        b,
        owner,
        [get(owner), get(key), get(value), absent, absent, num(DATA), c(0), call(b.arrayDefine), drop],
        ordinary,
      ),
    ],
  };
}

function internalize(b: ReviverBodies): Body {
  const holder = 0,
    key = 1,
    node = 2,
    reviver = 3,
    value = 4,
    context = 5,
    children = 6,
    keys = 7,
    childKey = 8,
    childRecord = 9,
    index = 10,
    length = 11;
  const arrayList = (): NeutralInstr[] => [get(value), set(keys)];
  const objectList = (): NeutralInstr[] => [get(value), call(b.names), set(keys)];
  // Arrays visit every initial index (including holes). Objects snapshot their enumerable own names before any callback.
  const walkChildren: NeutralInstr[] = [
    ...arrayTest(b, value, arrayList(), objectList()),
    ...kernelGetInto(b.read, [get(keys), ...b.k.lengthKey, get(keys)], childKey),
    get(childKey),
    call(b.unboxNumber),
    { op: "i32.trunc_f64_u" },
    set(length),
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            get(index),
            get(length),
            { op: "i32.ge_u" },
            { op: "br_if", depth: 1 },
            get(index),
            call(b.indexKey),
            set(childKey),
            get(keys),
            get(value),
            call(b.k.sameValue),
            { op: "i32.eqz" },
            iff(kernelGetInto(b.read, [get(keys), get(childKey), get(keys)], childKey)),
            absent,
            set(childRecord),
            get(children),
            { op: "object.is_null" },
            { op: "i32.eqz" },
            iff(kernelGetInto(b.read, [get(children), get(childKey), get(children)], childRecord)),
            get(value),
            get(childKey),
            get(value),
            get(childKey),
            get(childRecord),
            get(reviver),
            call(b.walk),
            call(b.apply),
            get(index),
            c(1),
            { op: "i32.add" },
            set(index),
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
  ];
  return {
    locals: [
      loc("value"),
      loc("context"),
      loc("children"),
      loc("keys"),
      loc("childKey"),
      loc("childRecord"),
      loc("index", i32),
      loc("length", i32),
    ],
    body: [
      ...readMember(b, holder, key, value),
      c(0),
      call(b.create),
      set(context),
      ...isRecord(b.record, node),
      iff([
        ...field(b.record, node, 0),
        get(value),
        call(b.k.sameValue),
        iff([
          ...field(b.record, node, 1),
          set(children),
          get(children),
          { op: "object.is_null" },
          iff(define(b.k, [get(context)], b.k.text("source"), field(b.record, node, 2))),
        ]),
      ]),
      ...abortOnProxy(b, value),
      ...isObject(b, value),
      iff(walkChildren),
      get(holder),
      get(reviver),
      get(key),
      get(value),
      get(context),
      call(b.invoke),
    ],
  };
}

export function buildJsonReviverBodies(b: ReviverBodies, text: number, stringType: number) {
  const { k, record: r, create } = b;
  const finish: Body = {
    locals: [],
    body: [
      get(0),
      { op: "object.is", type: r },
      iff([get(0), { op: "return" }]),
      get(0),
      toExtern,
      absent,
      get(3),
      get(2),
      { op: "i32.sub" },
      get(2),
      get(1),
      { op: "record.new", type: stringType },
      toExtern,
      { op: "record.new", type: r },
    ],
  };
  const parse: Body = {
    locals: [loc("parsed"), loc("root")],
    body: [
      get(0),
      get(1),
      { op: "object.is_null" },
      { op: "i32.eqz" },
      call(text),
      toExtern,
      set(2),
      ...isRecord(r, 2),
      { op: "i32.eqz" },
      iff([get(2), { op: "return" }]),
      c(0),
      call(create),
      set(3),
      ...define(k, [get(3)], k.text(""), field(r, 2, 0)),
      get(3),
      ...k.text(""),
      get(2),
      get(1),
      call(b.walk),
    ],
  };
  return { finish, parse, walk: internalize(b), apply: applyRevived(b) };
}
