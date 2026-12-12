// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7934) The Prepared realm's Symbol rows over the native carrier (`symbol-carrier-bodies.ts`): the interned
 * well-known Symbol of an id, a new Symbol with its own id, a Symbol's description and the carrier test. A property
 * key and strict equality tell Symbols apart by id, so a new Symbol's id is one no other Symbol has: the realm counts
 * them up from the last well-known id.
 */
import { WELL_KNOWN_SYMBOL_IDS, type WellKnownSymbolName } from "../../contracts/well-known-symbols.js";
import type { FuncHandle, GlobalHandle, Instr, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";

type Definition = { readonly locals: LocalDef[]; readonly body: Instr[] };

const WELL_KNOWN_NAMES = Object.keys(WELL_KNOWN_SYMBOL_IDS) as readonly WellKnownSymbolName[];
/** The id the realm's count of new Symbols starts after. */
export const LAST_WELL_KNOWN_SYMBOL_ID = Math.max(...Object.values(WELL_KNOWN_SYMBOL_IDS));
/** A well-known Symbol's description (§6.1.5.1), which its interned carrier does not store. */
const wellKnownDescription = (name: WellKnownSymbolName): string => `Symbol.${name}`;
export const WELL_KNOWN_SYMBOL_DESCRIPTIONS: readonly string[] = WELL_KNOWN_NAMES.map(wellKnownDescription);

const ID_FIELD = 0;
const DESCRIPTION_FIELD = 1;

/** `(i32) -> externref`: the interned Symbol of the id param 0. */
export function buildWellKnownSymbolDefinition(box: FuncHandle): Definition {
  return {
    locals: [],
    body: [
      { op: "local.get", index: 0 },
      { op: "call", funcIdx: box },
    ],
  };
}

/** `(externref) -> i32`: whether param 0 is a Symbol. */
export function buildIsSymbolDefinition(symbol: TypeHandle): Definition {
  return {
    locals: [],
    body: [{ op: "local.get", index: 0 }, { op: "any.convert_extern" }, { op: "ref.test", typeIdx: symbol }],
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
      { op: "any.convert_extern" },
      { op: "ref.cast_null", typeIdx: anyString },
      { op: "struct.new", typeIdx: symbol },
      { op: "extern.convert_any" },
    ],
  };
}

/**
 * `(externref) -> externref`: the description of the Symbol param 0, a native string: the one it was made with, a
 * well-known one's name (`literal` of it), or null where it has none.
 */
export function buildSymbolDescriptionDefinition(
  symbol: TypeHandle,
  anyString: TypeHandle,
  literal: (text: string) => Instr[],
): Definition {
  const SYMBOL = 1;
  const DESCRIPTION = 2;
  const named = WELL_KNOWN_NAMES.flatMap((name): Instr[] => [
    { op: "local.get", index: SYMBOL },
    { op: "struct.get", typeIdx: symbol, fieldIdx: ID_FIELD },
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
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: symbol },
      { op: "local.tee", index: SYMBOL },
      { op: "struct.get", typeIdx: symbol, fieldIdx: DESCRIPTION_FIELD },
      { op: "local.tee", index: DESCRIPTION },
      { op: "ref.is_null" },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "externref" } },
        then: [...named, { op: "ref.null.extern" }],
        else: [{ op: "local.get", index: DESCRIPTION }, { op: "extern.convert_any" }],
      },
    ],
  };
}
