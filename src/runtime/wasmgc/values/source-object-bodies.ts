// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O1) Bodies of the public source-object functions: each puts one `js.object.*` contract's signature in front
 * of the realm kernel's own algorithm, so no object algorithm is written twice.
 */
import type { FuncHandle, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { REALM_BRAND, UNHELD_ACCESS, type UnheldKeys } from "../../contracts/native-realm-catalog.js";
import { nativeStringLiteralHash } from "../../../shared/contracts/ordinary-record-layout.js";
import {
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
  clearObjectFlag,
  ifArrayBrand,
  isBrandedObject,
  markBrand,
  storeOwnDataValue,
} from "./ordinary-object-descriptor-common.js";
import { isBoundFunction } from "./builtin-function-bodies.js";
import { whereModuleBinding } from "./module-namespace-bodies.js";
import { symbolStorageIsComplete } from "./symbol-realm-bodies.js";
import { inheritedSetCheck } from "./ordinary-set-absent-chain.js";
import { answerAtProxy, carrierLink } from "./proxy-link-bodies.js";
import { abortOnProxy } from "./proxy-realm-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import {
  beforeEffectiveWrite,
  abortWhereMarked,
  branchIfShape,
  buildAccessorCall,
  findInStorage,
  ifSameObject,
  testEachKey,
  type AccessorCallOperands,
  type StorageLookupOperands,
  readModuleBinding,
} from "./builtin-function-property-bodies.js";
import { BUILTIN_FIXED_FLAG, BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import { isEnumerableGlobalKey, wherePresentGlobalKey } from "./global-key-bodies.js";
import { ORDINARY_OBJECT_READ_STATUS as status } from "./ordinary-object-access-bodies.js";
import {
  buildBuiltinFunctionParentStep,
  entryLink,
  linksEntries,
  ordinaryObject,
  unresolvedLink,
  type BuiltinFunctionPrototypeOperands,
} from "./builtin-function-prototype-bodies.js";

export interface SourceObjectDefinition {
  readonly locals: LocalDef[];
  readonly body: NeutralInstr[];
}

/**
 * `js.object.create-default`: OrdinaryObjectCreate(%Object.prototype%) with an explicit link to the realm's
 * Object.prototype, so a lookup never meets the storage's implicit-prototype state.
 */
export function buildSourceObjectCreateDefinition(d: SourceObjectCreateOperands): SourceObjectDefinition {
  return { locals: [], body: sourceObjectCreate(d) };
}

export interface SourceObjectCreateOperands {
  readonly objectTypeIdx: TypeHandle;
  readonly objectPrototype: FuncHandle;
  readonly createWithPrototype: FuncHandle;
}

/** The `create-default` instructions, leaving the new object's externref; (#7354 F1b) also a function's prototype. */
export function sourceObjectCreate(d: SourceObjectCreateOperands): NeutralInstr[] {
  return [
    { op: "call", funcIdx: d.objectPrototype },
    { op: "value.to_object" },
    { op: "object.as", type: d.objectTypeIdx },
    { op: "call", funcIdx: d.createWithPrototype },
  ];
}

/**
 * (#7354 C2) `js.object.create-with-prototype(prototype)`: OrdinaryObjectCreate(prototype) for an ordinary object of
 * this realm, [[Construct]]'s new object. Its caller passes only a value of the object kind; any other prototype is
 * the realm's Object.prototype (`create-default`) or the run-time abort there.
 */
export function buildSourceObjectCreateWithPrototypeDefinition(d: SourceObjectCreateOperands): SourceObjectDefinition {
  return {
    locals: [],
    body: [
      { op: "local.get", index: 0 },
      { op: "value.to_object" },
      { op: "object.as", type: d.objectTypeIdx },
      { op: "call", funcIdx: d.createWithPrototype },
    ],
  };
}

/**
 * (#8167) `js.object.set-prototype-link(object, prototype)`: the [[Prototype]] link of an ordinary object: a
 * derived class's `prototype` (ClassDefinitionEvaluation, §15.7.14 step 8), or (#8211) OrdinarySetPrototypeOf's. The caller passes an ordinary object of
 * this realm, whose link it becomes, or else `null`: the known-null link, as `create-null` makes it.
 */
export function buildSourceObjectSetPrototypeLinkDefinition(d: SourceObjectCreateOperands): SourceObjectDefinition {
  const object: NeutralInstr[] = [
    { op: "local.get", index: 0 },
    { op: "value.to_object" },
    { op: "object.as", type: d.objectTypeIdx },
  ];
  const prototype: NeutralInstr[] = [{ op: "local.get", index: 1 }, { op: "value.to_object" }];
  const linkFlags = (update: NeutralInstr[]): NeutralInstr[] => [
    ...object,
    ...object,
    { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.flags },
    ...update,
    { op: "record.set", type: d.objectTypeIdx, field: OBJECT_FIELD.flags },
  ];
  const { nullPrototype } = flags;
  return {
    locals: [],
    body: [
      ...prototype,
      { op: "object.is", type: d.objectTypeIdx },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          ...object,
          ...prototype,
          { op: "object.as", type: d.objectTypeIdx },
          { op: "record.set", type: d.objectTypeIdx, field: OBJECT_FIELD.proto },
          ...linkFlags([{ op: "i32.const", value: ~nullPrototype }, { op: "i32.and" }]),
        ],
        else: [
          ...object,
          { op: "object.null", type: d.objectTypeIdx },
          { op: "record.set", type: d.objectTypeIdx, field: OBJECT_FIELD.proto },
          ...linkFlags([{ op: "i32.const", value: nullPrototype }, { op: "i32.or" }]),
        ],
      },
    ],
  };
}

/**
 * (#9317) `js.object.link-function-prototype(object)`: the [[Prototype]] link of a fresh ordinary object to
 * %Function.prototype%. A record's link holds an ordinary object alone, so it stays null and unresolved, and the brand
 * tells the kernel's parent step what it is (`entryLink`).
 */
export function buildFunctionPrototypeLinkDefinition(objectTypeIdx: TypeHandle): SourceObjectDefinition {
  const object: NeutralInstr[] = [{ op: "local.get", index: 0 }];
  return {
    locals: [],
    body: [
      ...object,
      { op: "value.to_object" },
      { op: "object.as", type: objectTypeIdx },
      { op: "object.null", type: objectTypeIdx },
      { op: "record.set", type: objectTypeIdx, field: OBJECT_FIELD.proto },
      ...clearObjectFlag(objectTypeIdx, object, flags.nullPrototype),
      ...markBrand(objectTypeIdx, object, REALM_BRAND.functionHeir),
    ],
  };
}

/**
 * (#7354 C2) `js.object.inherits(object, prototype) -> i32`: OrdinaryHasInstance's walk (§7.3.21 step 6) over an
 * ordinary object's [[Prototype]] links. Every link of such an object is an explicit ordinary object
 * (`create-default`, `create-with-prototype`, `set-prototype-link`) and the last one is null, so the walk meets no
 * other layout; (#8130) but where the realm holds an object linked to an entry (`linksEntries`), the
 * chain continues through function objects, whose links are the kernel's [[GetPrototypeOf]]. So does (#9020) the chain of
 * a function (`fromFunction`), `js.object.function-inherits`. (#9723) `js.object.closes-cycle` (`endsAtProxy`) is
 * §10.1.2.1 step 8: it follows the link of a proxy carrier and ends at a proxy, where the others abort.
 * (#9757) Theirs is the run-time abort, where a TypedArray's chain goes on at a proxy: the realm cannot call its trap.
 */
export function buildSourceObjectInheritsDefinition(
  d: BuiltinFunctionPrototypeOperands,
  { fromFunction = false, endsAtProxy = false } = {},
): SourceObjectDefinition {
  const cursor = 2;
  const ordinaryLink: NeutralInstr[] = [
    { op: "local.get", index: cursor },
    { op: "value.to_object" },
    { op: "object.as", type: d.objectTypeIdx },
    { op: "record.get", type: d.objectTypeIdx, field: 0 },
    { op: "value.from_object" },
  ];
  const link: NeutralInstr[] =
    !linksEntries(d) && !fromFunction
      ? ordinaryLink
      : [
          { op: "local.get", index: cursor },
          { op: "value.to_object" },
          { op: "object.is", type: d.objectTypeIdx },
          {
            op: "if",
            blockType: { kind: "val", type: { kind: "externref" } },
            then: entryLink(d, cursor, ordinaryLink),
            else: [
              { op: "local.get", index: cursor },
              { op: "call", funcIdx: d.getPrototypeOf },
            ],
          },
        ];
  return {
    locals: [{ name: "cursor", type: { kind: "externref" } }],
    body: [
      { op: "local.get", index: 0 },
      { op: "local.set", index: cursor },
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          ...(endsAtProxy ? carrierLink(d.proxyLink!, cursor, link) : link),
          { op: "local.tee", index: cursor },
          { op: "object.is_null" },
          { op: "if", blockType: { kind: "empty" }, then: [{ op: "i32.const", value: 0 }, { op: "return" }] },
          { op: "local.get", index: cursor },
          { op: "local.get", index: 1 },
          { op: "call", funcIdx: d.sameValue },
          { op: "if", blockType: { kind: "empty" }, then: [{ op: "i32.const", value: 1 }, { op: "return" }] },
          ...(d.proxyLink && !endsAtProxy ? abortOnProxy(d.proxyLink, cursor) : []),
          { op: "br", depth: 0 },
        ],
      },
      { op: "unreachable" },
    ],
  };
}

/**
 * `js.object.get-prototype-of(object) -> externref`: [[GetPrototypeOf]] of an ordinary or function object, one step of
 * the heterogeneous walk (`buildBuiltinFunctionParentStep`). A link the realm cannot name aborts rather than answer a
 * wrong object: an unmodelled carrier, or a null link not marked as a known null (the global object's, JSON's).
 */
export function buildSourceObjectGetPrototypeOfDefinition(d: BuiltinFunctionPrototypeOperands): SourceObjectDefinition {
  const abort: NeutralInstr[] = [{ op: "unreachable" }];
  return {
    locals: [{ name: "next", type: { kind: "externref" } }],
    body: [...buildBuiltinFunctionParentStep(d, 0, 1, abort, abort), { op: "local.get", index: 1 }],
  };
}

/**
 * Answers 0 without looking up the key where only ordinary objects lie between `start` and a known end, and all of them
 * know their keys. Falls through otherwise, also where `prototype` is an ordinary object: the walk could meet it.
 */
function answerForOrdinaryPath(
  d: Pick<BuiltinFunctionPrototypeOperands, "objectTypeIdx">,
  { start, prototype, link }: Readonly<Record<"start" | "prototype" | "link", number>>,
): NeutralInstr[] {
  const empty = { kind: "empty" } as const;
  const isOrdinary = (local: number): NeutralInstr[] => [
    { op: "local.get", index: local },
    { op: "value.to_object" },
    { op: "object.is", type: d.objectTypeIdx },
  ];
  const nextObject: NeutralInstr[] = [
    ...ordinaryObject(d, link),
    { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.proto },
  ];
  return [
    { op: "local.get", index: start },
    { op: "local.set", index: link },
    {
      op: "block",
      blockType: empty,
      body: [
        ...isOrdinary(prototype),
        { op: "br_if", depth: 0 },
        {
          op: "loop",
          blockType: empty,
          body: [
            ...isOrdinary(link),
            { op: "i32.eqz" },
            { op: "br_if", depth: 1 },
            ...abortWhereMarked(d.objectTypeIdx, ordinaryObject(d, link), BUILTIN_IDENTITY_ONLY_FLAG, [
              { op: "br", depth: 2 },
            ]),
            ...unresolvedLink(d, link),
            { op: "br_if", depth: 1 },
            ...nextObject,
            { op: "object.is_null" },
            { op: "if", blockType: empty, then: [{ op: "i32.const", value: 0 }, { op: "return" }] },
            ...nextObject,
            { op: "value.from_object" },
            { op: "local.set", index: link },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
  ];
}

/** Whether the projected prototype, an identity-only object, or a fixed write receiver
 * prevents resolving this key. An absent prototype argument asks only about the object marks.
 * (#8108) An identity-only object's own key is its real property (a constructor's `@@species`): only a miss there is
 * unknown. No getter runs here. Ordinary [[Get]] or [[Set]] still uses the original receiver. */
export function buildSourceKeyPathUnresolved(d: BuiltinFunctionPrototypeOperands): SourceObjectDefinition {
  const [cursor, prototype, key, write, next] = [0, 1, 2, 3, 4];
  const answer = (value: number): NeutralInstr[] => [{ op: "i32.const", value }, { op: "return" }];
  const storage: NeutralInstr[] = [
    { op: "local.get", index: cursor },
    { op: "call", funcIdx: d.bag },
    { op: "value.to_object" },
    { op: "object.as", type: d.objectTypeIdx },
  ];
  const marked = (flag: number, onMarked = answer(1)) => abortWhereMarked(d.objectTypeIdx, storage, flag, onMarked);
  const ownOrUnknown: NeutralInstr[] = [
    ...storage,
    { op: "local.get", index: key },
    { op: "call", funcIdx: d.findOrdinary },
    { op: "object.is_null" },
    { op: "if", blockType: { kind: "empty" }, then: answer(1) },
    ...answer(0),
  ];
  return {
    locals: [{ name: "next", type: { kind: "externref" } }],
    body: [
      { op: "local.get", index: write },
      { op: "if", blockType: { kind: "empty" }, then: marked(BUILTIN_FIXED_FLAG) },
      ...answerForOrdinaryPath(d, { start: cursor, prototype, link: next }),
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          ...marked(BUILTIN_IDENTITY_ONLY_FLAG, [
            ...symbolStorageIsComplete(d, cursor, key),
            { op: "i32.eqz" },
            {
              op: "if",
              blockType: { kind: "empty" },
              // (#8368) Where the realm stores every own key of an object (a function kind's prototype), a miss is known.
              then: [
                ...branchIfShape(
                  cursor,
                  d.partialObjectShapes.filter(({ whole }) => whole),
                ),
                ...ownOrUnknown,
              ],
            },
          ]),
          { op: "local.get", index: cursor },
          { op: "local.get", index: key },
          { op: "call", funcIdx: d.findOwn },
          { op: "object.is_null" },
          { op: "i32.eqz" },
          { op: "if", blockType: { kind: "empty" }, then: answer(0) },
          { op: "local.get", index: cursor },
          { op: "local.get", index: prototype },
          { op: "call", funcIdx: d.sameValue },
          { op: "if", blockType: { kind: "empty" }, then: answer(1) },
          ...buildBuiltinFunctionParentStep(d, cursor, next, [{ op: "unreachable" }], []),
          // (#9723) The proxy answers the key itself: the access that follows asks it, or stops there.
          ...(d.proxyLink ? answerAtProxy(d.proxyLink, next, 0) : []),
          { op: "local.get", index: next },
          { op: "local.tee", index: cursor },
          { op: "object.is_null" },
          { op: "if", blockType: { kind: "empty" }, then: answer(0) },
          { op: "br", depth: 0 },
        ],
      },
      { op: "unreachable" },
    ],
  };
}

/** A data property's whole descriptor, every attribute present and true, with its value: CreateDataProperty's. */
export const CREATE_DATA_PROPERTY =
  flags.writable |
  flags.enumerable |
  flags.configurable |
  flags.writableSpecified |
  flags.enumerableSpecified |
  flags.configurableSpecified |
  flags.hasValue;

/** The kernel operands OrdinarySet reads: its walk, its define, and (#7354 O2) the accessor call. */
type SourceObjectSetOperands = Pick<
  BuiltinFunctionPrototypeOperands,
  | "lookup"
  | "state"
  | "mapTypeIdx"
  | "hashedStringType"
  | "flatStringType"
  | "hashKey"
  | "defineData"
  | "objInsertIdx"
  | "objGrowIdx"
  | "bag"
  | "isExtensible"
  | "nonExtensibleObjects"
  | "freezesBuiltIns"
  | "unmodelled"
> &
  StorageLookupOperands &
  AccessorCallOperands;
/**
 * A found property of an OrdinarySet whose value is local 2 and whose receiver is local 3: (#7354 O1) an accessor
 * without a setter answers false, (#7354 O2) one with a setter calls it and answers true; a read-only data property
 * answers false, and one with an attribute of `allowed` goes on.
 */
function refuseUnlessWritable(
  d: Pick<SourceObjectSetOperands, "entryTypeIdx"> & AccessorCallOperands,
  entry: number,
  setter: number,
  vector: number,
  allowed: number = flags.writable,
): NeutralInstr[] {
  const entryFlag = (flag: number): NeutralInstr[] => [
    { op: "local.get", index: entry },
    { op: "object.non_null" },
    { op: "record.get", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.flags },
    { op: "i32.const", value: flag },
    { op: "i32.and" },
  ];
  return [
    ...entryFlag(flags.accessor),
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: entry },
        { op: "object.non_null" },
        { op: "record.get", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.set },
        { op: "value.from_object" },
        { op: "local.tee", index: setter },
        { op: "object.is_null" },
        { op: "if", blockType: { kind: "empty" }, then: [{ op: "i32.const", value: 0 }, { op: "return" }] },
        ...buildAccessorCall(d, setter, 3, { vector, values: [[{ op: "local.get", index: 2 }]] }),
        { op: "drop" },
        { op: "i32.const", value: 1 },
        { op: "return" },
      ],
    },
    ...entryFlag(allowed),
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: [{ op: "i32.const", value: 0 }, { op: "return" }] },
  ];
}

/** `requireWritable` of the property the chain from local 0 holds under the key in local 1, if any. */
const lookupWritable = (
  d: Pick<SourceObjectSetOperands, "lookup">,
  status: number,
  entry: number,
  requireWritable: NeutralInstr[],
): NeutralInstr[] => [
  { op: "local.get", index: 0 },
  { op: "local.get", index: 1 },
  { op: "call", funcIdx: d.lookup },
  { op: "local.set", index: entry },
  { op: "local.tee", index: status },
  { op: "i32.const", value: 1 },
  { op: "i32.eq" },
  {
    op: "if",
    blockType: { kind: "empty" },
    then: requireWritable,
    else: [
      { op: "local.get", index: status },
      { op: "i32.const", value: 2 },
      { op: "i32.gt_u" },
      { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
    ],
  },
];

/**
 * (#7354 O3) `js.object.set(object, key, value, receiver)`: OrdinarySet (§10.1.9.2) over the kernel's own-property find
 * and lookup, the walk `get` takes. (#7354 F1b) An own writable data property of the receiver is updated with
 * `{ [[Value]] }` alone, so its attributes stay (a function's non-enumerable `prototype`, a prototype's
 * `constructor`); an inherited writable data property, or none (absent, or a miss at the realm's Object.prototype,
 * which every caller's key refusal makes a true miss), is CreateDataProperty on the receiver. A function's own
 * properties live in its bag, the storage both finds and defines use; (#7354 O1) an ordinary object's is itself. A
 * read-only data property (a function's own `length` or `name`, a property `Object.defineProperty` made read only)
 * or a setter-less accessor answers `false`; (#7354 O2) an accessor's setter is called with the receiver and the
 * value (`buildAccessorCall`, the getter's call too), answering `true`. (#7580) A write about to take effect on a
 * fixed bag aborts (`beforeEffectiveWrite`). Creating a property on a non-extensible receiver answers false; the check is
 * emitted only where the program can make an object non-extensible (`nonExtensibleObjects`).
 */
export function buildSourceObjectSetDefinition(
  d: SourceObjectSetOperands,
  /** (#7352) Where the realm holds arrays: its array define, which answers the define on an array receiver. */
  arrayDefine?: FuncHandle,
  stringWrapperType?: TypeHandle,
): SourceObjectDefinition {
  const [status, entry, storage, setter, vector] = [4, 5, 6, 7, 8];
  const requireWritable = refuseUnlessWritable(d, entry, setter, vector);
  // (#9262) What a frozen prototype holds, `toString` say, does not keep the receiver from having its own.
  const mayOverride = d.freezesBuiltIns
    ? refuseUnlessWritable(d, entry, setter, vector, flags.writable | flags.frozenBuiltIn)
    : requireWritable;
  // The define on the receiver's storage with descriptor word `word`, answering true; (#7354 A1) an array's answers
  // whether ArrayDefineOwnProperty accepted it (a new index past a read-only `length` is rejected, not thrown).
  const ordinaryDefine = (word: number): NeutralInstr[] => [
    { op: "local.get", index: storage },
    { op: "local.get", index: 1 },
    { op: "local.get", index: 2 },
    { op: "f64.const", value: word },
    { op: "call", funcIdx: d.defineData },
    { op: "i32.const", value: 1 },
  ];
  const define = (word: number, ordinary = ordinaryDefine(word)): NeutralInstr[] =>
    arrayDefine === undefined
      ? ordinary
      : ifArrayBrand(
          d.objectTypeIdx,
          [{ op: "local.get", index: storage }],
          { kind: "val", type: { kind: "i32" } },
          [
            { op: "local.get", index: storage },
            { op: "local.get", index: 1 },
            { op: "local.get", index: 2 },
            { op: "value.null" },
            { op: "value.null" },
            { op: "f64.const", value: word },
            { op: "i32.const", value: 0 },
            { op: "call", funcIdx: arrayDefine },
          ],
          ordinary,
        );
  const store = storeOwnDataValue(d.entryTypeIdx, entry, 2);
  // The String definer may check virtual indices before consulting the ordinary table.
  const ownDataStore: NeutralInstr[] =
    stringWrapperType === undefined
      ? store
      : [
          { op: "local.get", index: storage },
          { op: "value.to_object" },
          { op: "object.is", type: stringWrapperType },
          {
            op: "if",
            blockType: { kind: "val", type: { kind: "i32" } },
            then: ordinaryDefine(flags.hasValue),
            else: store,
          },
        ];
  const storageObject: NeutralInstr[] = [
    { op: "local.get", index: storage },
    { op: "value.to_object" },
    { op: "object.as", type: d.objectTypeIdx },
  ];
  const inherited = inheritedSetCheck(
    d,
    stringWrapperType ?? d.stringWrapperType,
    storage,
    entry,
    vector + 1,
    lookupWritable(d, status, entry, mayOverride),
  );
  return {
    locals: [
      { name: "status", type: { kind: "i32" } },
      { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "storage", type: { kind: "externref" } },
      { name: "setter", type: { kind: "externref" } },
      { name: "vector", type: { kind: "externref" } },
      ...inherited.locals,
    ],
    body: [
      // A function's own properties live in its bag; (#7354 O1) an ordinary object is its own.
      { op: "local.get", index: 3 },
      { op: "call", funcIdx: d.bag },
      { op: "local.set", index: storage },
      ...findInStorage(d, storage, 1, 3),
      { op: "local.tee", index: entry },
      { op: "object.is_null" },
      { op: "i32.eqz" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          ...requireWritable,
          ...beforeEffectiveWrite(d, storageObject),
          ...define(flags.hasValue, ownDataStore),
          { op: "return" },
        ],
      },
      ...inherited.body,
      ...(d.nonExtensibleObjects
        ? ([
            { op: "local.get", index: 3 },
            { op: "call", funcIdx: d.isExtensible },
            { op: "i32.eqz" },
            { op: "if", blockType: { kind: "empty" }, then: [{ op: "i32.const", value: 0 }, { op: "return" }] },
          ] as NeutralInstr[])
        : []),
      ...define(CREATE_DATA_PROPERTY),
    ],
  };
}

/**
 * (#8860) `js.object.set-primitive(object, key, value, receiver)`: OrdinarySet of a primitive receiver, whose chain
 * starts at its wrapper prototype `object`. A setter on the chain is called with the primitive; every other property,
 * and none, answers false, since only an object can get the value (§10.1.9.2 step 2.b).
 */
export function buildPrimitiveSetDefinition(d: SourceObjectSetOperands): SourceObjectDefinition {
  const [status, entry, setter, vector] = [4, 5, 6, 7];
  return {
    locals: [
      { name: "status", type: { kind: "i32" } },
      { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "setter", type: { kind: "externref" } },
      { name: "vector", type: { kind: "externref" } },
    ],
    body: [
      ...lookupWritable(d, status, entry, refuseUnlessWritable(d, entry, setter, vector)),
      { op: "i32.const", value: 0 },
    ],
  };
}

/**
 * Keeps the status of the kernel's HasProperty on the stack, `local` as scratch: the run-time abort where the kernel has
 * no answer, as at a proxy.
 */
export const stopUnlessKnown = (local: number): NeutralInstr[] => [
  { op: "local.tee", index: local },
  { op: "i32.const", value: status.needsImplicitPrototype },
  { op: "i32.gt_u" },
  { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
  { op: "local.get", index: local },
];

/**
 * Read the kernel's HasProperty status. An incomplete root answers `false`, so the caller can supply a fallback; an
 * unavailable receiver traps.
 */
export function buildSourceObjectHasDefinition(d: { readonly has: FuncHandle }): SourceObjectDefinition {
  return {
    locals: [{ name: "status", type: { kind: "i32" } }],
    body: [
      { op: "local.get", index: 0 },
      { op: "local.get", index: 1 },
      { op: "call", funcIdx: d.has },
      ...stopUnlessKnown(2),
      { op: "i32.const", value: status.present },
      { op: "i32.eq" },
    ],
  };
}

/** The hash of each name in `unheld`, as `hashKey` answers it: without the bit that marks a kept one. */
export function unheldKeyHashes(unheld: UnheldKeys): readonly number[] {
  const names = [...unheld.error, ...unheld.boundFunction, ...unheld.objects.flatMap(({ keys }) => keys)];
  return names.map((name) => nativeStringLiteralHash(name) & 0x7fffffff);
}

/** Whether the word in `local` is one of `constants`, by halves. */
function isOneOf(local: number, constants: readonly number[]): NeutralInstr[] {
  const search = (sorted: readonly number[]): NeutralInstr[] => {
    if (sorted.length <= 1)
      return sorted.length === 0
        ? [{ op: "i32.const", value: 0 }]
        : [{ op: "local.get", index: local }, { op: "i32.const", value: sorted[0]! }, { op: "i32.eq" }];
    const middle = sorted.length >> 1;
    return [
      { op: "local.get", index: local },
      { op: "i32.const", value: sorted[middle]! },
      { op: "i32.lt_s" },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "i32" } },
        then: search(sorted.slice(0, middle)),
        else: search(sorted.slice(middle)),
      },
    ];
  };
  return search([...new Set(constants)].sort((a, b) => a - b));
}

/**
 * (#7692) `js.object.unheld(object, key, selector) -> i32`: whether a member the realm left out (`unheld`) would answer
 * the access `selector` names (`UNHELD_ACCESS`) of `key` on `object`, before any property the realm holds: V8's own
 * `stack` of an error (but for `own`), or one of a held object's keys, on the chain walked with the kernel's
 * [[GetPrototypeOf]] step, met before an object that owns `key` (which answers the access exactly, so a property behind
 * a left-out member never stands in for it). Every key of the object counts at `object` itself and, for a read, past
 * it; past it a write counts only those that stop it creating `object`'s own property (each object's first `blocking`,
 * and `stack`, an accessor; (#9249) every one where the object may be frozen, which makes them read-only), and a delete
 * and `own` none. (#8827) A read past a bound function counts `boundFunction`, V8's
 * keys of %Error%: its [[Prototype]] is its target's (§10.4.1.3), which may be that constructor, but Function.prototype
 * in the realm (#8133). Those keys are writable, so a write creates the bound function's own property. A link the kernel
 * cannot follow aborts.
 *
 * (#9153) Most keys are none of the names, which their hash tells: `hashes` are those of all names.
 */
export function buildSourceObjectUnheldDefinition(
  d: BuiltinFunctionPrototypeOperands & { readonly findOwn: FuncHandle },
  hashes: readonly number[],
  unheld: UnheldKeys<readonly NeutralInstr[], readonly NeutralInstr[]>,
): SourceObjectDefinition {
  const [selector, cursor, next, allKeys, hash] = [2, 3, 4, 5, 6];
  const answer = (value: number): NeutralInstr[] => [{ op: "i32.const", value }, { op: "return" }];
  const tests = (keys: readonly (readonly NeutralInstr[])[]): NeutralInstr[] =>
    testEachKey(d.sameValue, 1, keys, [{ op: "if", blockType: { kind: "empty" }, then: answer(1) }]);
  const testsWhere = (cond: readonly NeutralInstr[], keys: readonly (readonly NeutralInstr[])[]): NeutralInstr[] =>
    keys.length === 0 ? [] : [...cond, { op: "if", blockType: { kind: "empty" }, then: tests(keys) }];
  const compareAccess = (op: "i32.eq" | "i32.ne" | "i32.ge_u", access: number): NeutralInstr[] => [
    { op: "local.get", index: selector },
    { op: "i32.const", value: access },
    { op },
  ];
  const abort: NeutralInstr[] = [{ op: "unreachable" }];
  // The realm cannot tell a frozen object from another one that is not extensible: its left-out keys have no attributes.
  const orFrozen: NeutralInstr[] = d.nonExtensibleObjects
    ? [{ op: "local.get", index: cursor }, { op: "call", funcIdx: d.isExtensible }, { op: "i32.eqz" }, { op: "i32.or" }]
    : [];
  return {
    locals: [
      { name: "cursor", type: { kind: "externref" } },
      { name: "next", type: { kind: "externref" } },
      { name: "allKeys", type: { kind: "i32" } },
      { name: "hash", type: { kind: "i32" } },
    ],
    body: [
      { op: "local.get", index: 1 },
      { op: "call", funcIdx: d.hashKey },
      { op: "local.set", index: hash },
      ...isOneOf(hash, hashes),
      { op: "i32.eqz" },
      { op: "if", blockType: { kind: "empty" }, then: answer(0) },
      { op: "local.get", index: 0 },
      { op: "local.set", index: cursor },
      { op: "i32.const", value: 1 },
      { op: "local.set", index: allKeys },
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          { op: "local.get", index: cursor },
          { op: "local.get", index: 1 },
          { op: "call", funcIdx: d.findOwn },
          { op: "object.is_null" },
          { op: "i32.eqz" },
          { op: "if", blockType: { kind: "empty" }, then: answer(0) },
          ...testsWhere(
            [
              ...isBrandedObject(d.objectTypeIdx, [{ op: "local.get", index: cursor }], REALM_BRAND.error),
              { op: "i32.const", value: 0 },
              { op: "i32.ne" },
              ...compareAccess("i32.ne", UNHELD_ACCESS.own),
              { op: "i32.and" },
            ],
            unheld.error,
          ),
          ...unheld.objects.flatMap(({ object, keys, blocking }) =>
            ifSameObject(cursor, object, [
              ...tests(keys.slice(0, blocking)),
              // Every key counts at `object`, or for a read.
              ...testsWhere([{ op: "local.get", index: allKeys }, ...orFrozen], keys.slice(blocking)),
            ]),
          ),
          // A delete and `own` stop at `object`.
          ...compareAccess("i32.ge_u", UNHELD_ACCESS.delete),
          { op: "if", blockType: { kind: "empty" }, then: answer(0) },
          ...testsWhere(
            [...isBoundFunction(d, cursor), ...compareAccess("i32.eq", UNHELD_ACCESS.read), { op: "i32.and" }],
            unheld.boundFunction,
          ),
          ...buildBuiltinFunctionParentStep(d, cursor, next, abort, abort),
          { op: "local.get", index: next },
          { op: "object.is_null" },
          { op: "if", blockType: { kind: "empty" }, then: answer(0) },
          { op: "local.get", index: next },
          { op: "local.set", index: cursor },
          ...compareAccess("i32.eq", UNHELD_ACCESS.read),
          { op: "local.set", index: allKeys },
          { op: "br", depth: 0 },
        ],
      },
      { op: "unreachable" },
    ],
  };
}

/**
 * (#7354 P1, G1) `js.object.intrinsic(selector) -> externref`: the realm value `selector` names
 * (`NATIVE_VALUE_INTRINSICS`), read once the realm is initialized: a built-in function object through its entry's
 * getter, (#7561) a prototype object and (#7609) the global object from its global. `values` holds what the realm has;
 * the caller passes only selectors the realm holds (it holds what is named).
 */
export function buildSourceObjectIntrinsicDefinition(d: {
  readonly values: readonly { readonly selector: number; readonly value: readonly NeutralInstr[] }[];
}): SourceObjectDefinition {
  const values = d.values;
  // A table costs one label per slot and one nested block per held value.
  // Keep tiny, sparse and deeply nested selections on the comparison path.
  if (values.length >= 4 && values.length <= 256) {
    const selectors = values.map(({ selector }) => selector);
    const first = Math.min(...selectors);
    const span = Math.max(...selectors) - first + 1;
    if (span <= 2 * values.length && selectors.every(Number.isInteger)) {
      const miss = values.length;
      const targets = new Array<number>(span).fill(miss);
      const empty = { kind: "empty" } as const;
      let body: NeutralInstr[] = [{ op: "local.get", index: 0 }];
      if (first !== 0) body.push({ op: "i32.const", value: first }, { op: "i32.sub" });
      body.push({ op: "br_table", targets, defaultDepth: miss });
      for (const [depth, { selector, value }] of values.entries()) {
        // Slots point at the first matching arm, just as the comparisons do.
        const slot = selector - first;
        if (targets[slot] === miss) targets[slot] = depth;
        body = [{ op: "block", blockType: empty, body }, ...value, { op: "return" }];
      }
      return { locals: [], body: [{ op: "block", blockType: empty, body }, { op: "unreachable" }] };
    }
  }
  return {
    locals: [],
    body: [
      ...d.values.flatMap(({ value, selector }): NeutralInstr[] => [
        { op: "local.get", index: 0 },
        { op: "i32.const", value: selector },
        { op: "i32.eq" },
        { op: "if", blockType: { kind: "empty" }, then: [...value, { op: "return" }] },
      ]),
      { op: "unreachable" },
    ],
  };
}

/**
 * (#7354 P1) `js.object.has-own(object, key, selector) -> i32`: HasOwnProperty (§7.3.12) of a canonical key on an
 * ordinary or function object, through the kernel's own-property find (a function's own properties are in its bag);
 * selector 1 also requires the property to be enumerable (`propertyIsEnumerable`, §20.1.3.4). (#8414) A key the
 * global object has without storing it is answered before the find, which aborts on it.
 */
export function buildSourceObjectHasOwnDefinition(d: BuiltinFunctionPrototypeOperands): SourceObjectDefinition {
  const [entry, state, getter] = [3, 4, d.globalObject ? 5 : 4];
  return {
    locals: [
      { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      ...(d.globalObject ? [{ name: "state", type: { kind: "i32" } } as const] : []),
      ...(d.moduleBindings ? [{ name: "getter", type: { kind: "externref" } } as const] : []),
    ],
    body: [
      ...wherePresentGlobalKey(d, state, [
        ...isEnumerableGlobalKey(state),
        { op: "local.get", index: 2 },
        { op: "i32.eqz" },
        { op: "i32.or" },
        { op: "return" },
      ]),
      { op: "local.get", index: 0 },
      { op: "local.get", index: 1 },
      { op: "call", funcIdx: d.findOwn },
      { op: "local.tee", index: entry },
      { op: "object.is_null" },
      { op: "if", blockType: { kind: "empty" }, then: [{ op: "i32.const", value: 0 }, { op: "return" }] },
      // (#8162) [[GetOwnProperty]] reads the binding of a namespace object's export, which may throw.
      ...(d.moduleBindings
        ? whereModuleBinding(d.entryTypeIdx, entry, [...readModuleBinding(d, 0, entry, getter), { op: "drop" }])
        : []),
      { op: "local.get", index: 2 },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "i32" } },
        then: [
          { op: "local.get", index: entry },
          { op: "object.non_null" },
          { op: "record.get", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.flags },
          { op: "i32.const", value: flags.enumerable },
          { op: "i32.and" },
          { op: "i32.const", value: 0 },
          { op: "i32.ne" },
        ],
        else: [{ op: "i32.const", value: 1 }],
      },
    ],
  };
}
