// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7934) The Prepared realm's Symbol rows over the native carrier (`symbol-carrier-bodies.ts`): the interned
 * well-known Symbol of an id, a new Symbol with its own id, a Symbol's description and the carrier test. A property
 * key and strict equality tell Symbols apart by id, so a new Symbol's id is one no other Symbol has: the realm counts
 * them up from the last well-known id.
 */
import { WELL_KNOWN_SYMBOL_IDS, type WellKnownSymbolName } from "../../contracts/well-known-symbols.js";
import type { BuiltinFunctionPropertyOperands } from "./builtin-function-property-bodies.js";
import type { RealmWrapperKind } from "./primitive-wrapper-bodies.js";
import type { FuncHandle, GlobalHandle, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";

type Definition = { readonly locals: LocalDef[]; readonly body: NeutralInstr[] };

const WELL_KNOWN_NAMES = Object.keys(WELL_KNOWN_SYMBOL_IDS) as readonly WellKnownSymbolName[];
/** The id the realm's count of new Symbols starts after. */
export const LAST_WELL_KNOWN_SYMBOL_ID = Math.max(...Object.values(WELL_KNOWN_SYMBOL_IDS));
/** A well-known Symbol's description (§6.1.5.1), which its interned carrier does not store. */
const wellKnownDescription = (name: WellKnownSymbolName): string => `Symbol.${name}`;
export const WELL_KNOWN_SYMBOL_DESCRIPTIONS: readonly string[] = WELL_KNOWN_NAMES.map(wellKnownDescription);

const ID_FIELD = 0;
const DESCRIPTION_FIELD = 1;

/** `(externref) -> i32`: whether param 0 is a Symbol. */
export function buildIsSymbolDefinition(symbol: TypeHandle): Definition {
  return {
    locals: [],
    body: [{ op: "local.get", index: 0 }, { op: "value.to_object" }, { op: "object.is", type: symbol }],
  };
}

/** `(externref) -> externref`: a new Symbol whose description is the native string param 0 (null: none). */
export function buildSymbolCreateDefinition(
  symbol: TypeHandle,
  anyString: TypeHandle,
  lastId: GlobalHandle,
): Definition {
  return {
    locals: [],
    body: [
      { op: "global.get", index: lastId },
      { op: "i32.const", value: 1 },
      { op: "i32.add" },
      { op: "global.set", index: lastId },
      { op: "global.get", index: lastId },
      { op: "local.get", index: 0 },
      { op: "value.to_object" },
      { op: "object.as", type: anyString, nullable: true },
      { op: "record.new", type: symbol },
      { op: "value.from_object" },
    ],
  };
}

/**
 * `(externref) -> externref`: the description of the Symbol param 0, a native string: the one it was made with, a
 * well-known one's name (`literal` of it), or `absent` (null, unless given) where it has none.
 */
export function buildSymbolDescriptionDefinition(
  symbol: TypeHandle,
  anyString: TypeHandle,
  literal: (text: string) => NeutralInstr[],
  absent: NeutralInstr[] = [{ op: "value.null" }],
): Definition {
  const SYMBOL = 1;
  const DESCRIPTION = 2;
  const named = WELL_KNOWN_NAMES.flatMap((name): NeutralInstr[] => [
    { op: "local.get", index: SYMBOL },
    { op: "record.get", type: symbol, field: ID_FIELD },
    { op: "i32.const", value: WELL_KNOWN_SYMBOL_IDS[name] },
    { op: "i32.eq" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [...literal(wellKnownDescription(name)), { op: "return" }],
    },
  ]);
  return {
    locals: [
      { name: "symbol", type: { kind: "ref_null", typeIdx: symbol } },
      { name: "description", type: { kind: "ref_null", typeIdx: anyString } },
    ],
    body: [
      { op: "local.get", index: 0 },
      { op: "value.to_object" },
      { op: "object.as", type: symbol },
      { op: "local.tee", index: SYMBOL },
      { op: "record.get", type: symbol, field: DESCRIPTION_FIELD },
      { op: "local.tee", index: DESCRIPTION },
      { op: "object.is_null" },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "externref" } },
        then: [...named, ...absent],
        else: [{ op: "local.get", index: DESCRIPTION }, { op: "value.from_object" }],
      },
    ],
  };
}

/**
 * `(externref) -> externref`: `get Symbol.prototype.description` (§20.4.3.2) of the receiver param 0: thisSymbolValue
 * (a Symbol object's, of the kind `wrapper` where the realm holds one, else `incompatible` for any other value), then
 * its description, `undefined` where it has none.
 */
export function buildSymbolDescriptionGetterDefinition(
  symbol: TypeHandle,
  anyString: TypeHandle,
  literal: (text: string) => NeutralInstr[],
  undefinedValue: NeutralInstr[],
  incompatible: NeutralInstr[],
  wrapper: RealmWrapperKind | undefined,
): Definition {
  const description = buildSymbolDescriptionDefinition(symbol, anyString, literal, undefinedValue);
  const isA = (typeIdx: TypeHandle): NeutralInstr[] => [
    { op: "local.get", index: 0 },
    { op: "value.to_object" },
    { op: "object.is", type: typeIdx },
  ];
  const unwrap: NeutralInstr[] = wrapper
    ? [
        ...isA(wrapper.typeIdx),
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            { op: "local.get", index: 0 },
            { op: "call", funcIdx: wrapper.read },
            { op: "value.from_object" },
            { op: "local.set", index: 0 },
          ],
        },
      ]
    : [];
  return {
    locals: description.locals,
    body: [
      ...unwrap,
      ...isA(symbol),
      { op: "i32.eqz" },
      { op: "if", blockType: { kind: "empty" }, then: incompatible },
      ...description.body,
    ],
  };
}

// The registry is a dense prefix of a growable array of Symbol carriers.
// Each entry owns its original string key in [[Description]]. A fresh Symbol
// with an equal description never appears in this table.
interface Registry {
  readonly symbol: TypeHandle;
  readonly table: TypeHandle;
  readonly global: GlobalHandle;
}
const TABLE = 1,
  INDEX = 2,
  ENTRY = 3,
  GROWN = 4;
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const empty = { kind: "empty" } as const;

function registryScan(d: Registry, matches: NeutralInstr[], result: NeutralInstr[]): Definition {
  return {
    locals: [
      { name: "registry", type: { kind: "ref_null", typeIdx: d.table } },
      { name: "index", type: { kind: "i32" } },
      { name: "entry", type: { kind: "ref_null", typeIdx: d.symbol } },
    ],
    body: [
      { op: "global.get", index: d.global },
      set(TABLE),
      {
        op: "block",
        blockType: empty,
        body: [
          get(TABLE),
          { op: "object.is_null" },
          { op: "br_if", depth: 0 },
          {
            op: "loop",
            blockType: empty,
            body: [
              get(INDEX),
              get(TABLE),
              { op: "sequence.length" },
              { op: "i32.eq" },
              { op: "br_if", depth: 1 },
              get(TABLE),
              get(INDEX),
              { op: "sequence.get", type: d.table },
              { op: "local.tee", index: ENTRY },
              { op: "object.is_null" },
              { op: "br_if", depth: 1 },
              ...matches,
              { op: "if", blockType: empty, then: [...result, { op: "return" }] },
              get(INDEX),
              { op: "i32.const", value: 1 },
              { op: "i32.add" },
              set(INDEX),
              { op: "br", depth: 0 },
            ],
          },
        ],
      },
    ],
  };
}

function ensureRegistryCapacity(d: Registry): NeutralInstr[] {
  return [
    get(TABLE),
    { op: "object.is_null" },
    {
      op: "if",
      blockType: empty,
      then: [
        { op: "i32.const", value: 8 },
        { op: "sequence.new_default", type: d.table },
        set(TABLE),
        get(TABLE),
        { op: "global.set", index: d.global },
      ],
      else: [
        get(INDEX),
        get(TABLE),
        { op: "sequence.length" },
        { op: "i32.eq" },
        {
          op: "if",
          blockType: empty,
          then: [
            get(INDEX),
            { op: "i32.const", value: 2 },
            { op: "i32.mul" },
            { op: "sequence.new_default", type: d.table },
            set(GROWN),
            get(GROWN),
            { op: "i32.const", value: 0 },
            get(TABLE),
            { op: "i32.const", value: 0 },
            get(INDEX),
            { op: "sequence.copy", to: d.table, from: d.table },
            get(GROWN),
            set(TABLE),
            get(TABLE),
            { op: "global.set", index: d.global },
          ],
        },
      ],
    },
  ];
}

/** Symbol.for. The caller finished ToString before entering the registry. */
export function buildSymbolForDefinition(
  d: Registry,
  anyString: TypeHandle,
  equals: FuncHandle,
  create: FuncHandle,
): Definition {
  const scan = registryScan(
    d,
    [
      get(ENTRY),
      { op: "record.get", type: d.symbol, field: DESCRIPTION_FIELD },
      { op: "object.non_null" },
      get(0),
      { op: "value.to_object" },
      { op: "object.as", type: anyString },
      { op: "call", funcIdx: equals },
    ],
    [get(ENTRY), { op: "value.from_object" }],
  );
  return {
    locals: [...scan.locals, { name: "grown", type: { kind: "ref_null", typeIdx: d.table } }],
    body: [
      ...scan.body,
      ...ensureRegistryCapacity(d),
      get(TABLE),
      get(INDEX),
      get(0),
      { op: "call", funcIdx: create },
      { op: "value.to_object" },
      { op: "object.as", type: d.symbol },
      { op: "local.tee", index: ENTRY },
      { op: "sequence.set", type: d.table },
      get(ENTRY),
      { op: "value.from_object" },
    ],
  };
}

/** Symbol.keyFor. A missing registry key returns the native string absence sentinel. */
export function buildSymbolKeyForDefinition(d: Registry): Definition {
  const scan = registryScan(
    d,
    [
      get(ENTRY),
      { op: "record.get", type: d.symbol, field: ID_FIELD },
      get(0),
      { op: "value.to_object" },
      { op: "object.as", type: d.symbol },
      { op: "record.get", type: d.symbol, field: ID_FIELD },
      { op: "i32.eq" },
    ],
    [get(ENTRY), { op: "record.get", type: d.symbol, field: DESCRIPTION_FIELD }, { op: "value.from_object" }],
  );
  return { locals: scan.locals, body: [...scan.body, { op: "value.null" }] };
}

/** The bit of a program-created Symbol beside those of the well-known ones, which their ids number. */
const PROGRAM_SYMBOL_BIT = 31;

/**
 * `[] -> [i32]`: whether the storage of the identity-only object in local `owner`, which has missed the Symbol key in
 * local `key`, holds every such key the object owns, so the miss is certain. A program-created Symbol is absent on every
 * partial prototype, a well-known one where `absentSymbolIds` has it. (#8350) A constructor's Symbol keys are
 * listed whole and seeded wherever the program can name them (`heldSymbolKeyedValues`), so it lacks every other.
 */
export function symbolStorageIsComplete(
  d: Pick<
    BuiltinFunctionPropertyOperands,
    "propertySymbolType" | "partialObjectShapes" | "sameValue" | "objectTypeIdx"
  >,
  owner: number,
  key: number,
): NeutralInstr[] {
  const get = (index: number): PlainInstr => ({ op: "local.get", index });
  const n = (value: number): PlainInstr => ({ op: "i32.const", value });
  const symbol = d.propertySymbolType;
  const value: NeutralInstr[] = [get(key), { op: "value.to_object" }];
  const symbolId = (): NeutralInstr[] => [
    ...structuredClone(value),
    { op: "object.as", type: symbol },
    { op: "record.get", type: symbol, field: ID_FIELD },
  ];
  return [
    ...value,
    { op: "object.is", type: symbol },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [
        // The Symbols the owner lacks, a bit each: no bit unless it is one of the partial objects.
        n(0),
        ...d.partialObjectShapes.flatMap(({ singleton, absentSymbolIds }): NeutralInstr[] => [
          n([PROGRAM_SYMBOL_BIT, ...absentSymbolIds].reduce((mask, id) => mask | (1 << id), 0)),
          get(owner),
          { op: "global.get", index: singleton },
          { op: "call", funcIdx: d.sameValue },
          { op: "i32.mul" },
          { op: "i32.or" },
        ]),
        ...symbolId(),
        n(PROGRAM_SYMBOL_BIT),
        ...symbolId(),
        n(LAST_WELL_KNOWN_SYMBOL_ID),
        { op: "i32.le_u" },
        { op: "select" },
        { op: "i32.shr_u" },
        n(1),
        { op: "i32.and" },
        get(owner),
        { op: "value.to_object" },
        { op: "object.is", type: d.objectTypeIdx },
        { op: "i32.eqz" },
        { op: "i32.or" },
      ],
      else: [n(0)],
    },
  ];
}
