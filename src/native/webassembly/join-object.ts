// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Puts the functions of LLVM's object file into the module they were made from. Memory, table, globals, data and
// exports stay the module's, so a host or a system call finds everything where it was.

import { BRANCH_HINT_SECTION } from "../../emit/branch-hint-section.js";
import { WasmEncoder } from "../../emit/encoder.js";
import { writeFunctionNames } from "../../emit/name-section.js";
import { readCustomSections, withCustomSection } from "../../emit/wasm-sections.js";
import { emitLinked } from "../../link/emit.js";
import type { IndexMap } from "../../link/instructions.js";
import { IMPORT_SPACES } from "../../link/layout.js";
import { type ParsedObject, parseObject, SYMBOL_UNDEFINED, SYMTAB_FUNCTION } from "../../link/reader.js";
import { type NativeModule, NativeUnsupportedError, supported } from "../decode-module.js";
import type { ModuleNames } from "../function-to-llvm.js";
import { globalsFor, makeBorder } from "./border.js";
import { relayedFunction } from "./tail-calls.js";
import { cellSymbol, type NamedCell } from "./wasm-machine.js";

/** Sections about functions and places in the code, which are others now. */
const OUTDATED: ReadonlySet<string> = new Set(["name", BRANCH_HINT_SECTION]);

/** `cells` are the globals that `object` needs besides the module's own. */
export function joinObject(
  module: NativeModule,
  names: ModuleNames,
  cells: readonly NamedCell[],
  object: Uint8Array,
): Uint8Array {
  const own = supported(() => parseObject("the module", module.bytes));
  const made = parseObject("LLVM's object", object);
  if (made.data.length > 0) throw new NativeUnsupportedError("a function for which LLVM wants data of its own");

  const functions = functionPlaces(module, names, made);
  const placeOf = (index: number): number => known(functions, names.functionName(index));
  const globals = new Map(
    [
      ...module.globals.map(({ type }, global) => cellSymbol({ global: names.globals.of(global) }, type)),
      ...cells.map(({ symbol }) => symbol),
    ].map((symbol, index) => [symbol, index]),
  );
  const border = makeBorder(module, names, {
    placeOf,
    globalOf: (symbol) => known(globals, symbol),
    first: module.imports.length + made.functions.length,
  });

  const stays: IndexMap = (space, index) => (space === "function" ? placeOf(index) : index);
  const finished: IndexMap = (_space, index) => index;
  const joined = emitLinked(
    [
      { ...own, start: undefined, functions: [], code: [] },
      made,
      {
        ...EMPTY,
        start: module.start === undefined ? undefined : border.entry(module.start),
        globals: globalsFor(cells),
        functions: border.functions,
        code: border.code,
      },
    ],
    {
      modules: [{ map: stays }, { map: madeMap(made, own, functions, globals) }, { map: finished }],
      hostImports: own.imports.map((entry) => ({ module: { map: stays }, entry })),
    },
    own.exports.map((entry) =>
      IMPORT_SPACES[entry.kind] === "function" ? { ...entry, index: border.entry(entry.index) } : entry,
    ),
  );
  return withOtherSections(joined, module, names, functions);
}

function known(places: ReadonlyMap<string, number>, name: string): number {
  const place = places.get(name);
  if (place === undefined) throw new NativeUnsupportedError(`LLVM's use of ${name}, which the module does not have`);
  return place;
}

const importsOf = ({ imports }: ParsedObject, space: "function" | "global") =>
  imports.filter(({ kind }) => IMPORT_SPACES[kind] === space);

/** Where each function stands in the joined module by its name in LLVM's text: the imports, then what LLVM made. */
function functionPlaces(module: NativeModule, names: ModuleNames, made: ParsedObject): ReadonlyMap<string, number> {
  const moved = module.imports.length - importsOf(made, "function").length;
  return new Map([
    ...module.imports.map((_, index): [string, number] => [names.functionName(index), index]),
    ...made.symbols
      .filter(({ kind, flags }) => kind === SYMTAB_FUNCTION && !(flags & SYMBOL_UNDEFINED))
      .map(({ name, index }): [string, number] => [`@${name}`, index + moved]),
  ]);
}

/** LLVM's object defines functions and types alone. Its types stand behind the module's, whose cells it imports. */
function madeMap(
  made: ParsedObject,
  own: ParsedObject,
  functions: ReadonlyMap<string, number>,
  globals: ReadonlyMap<string, number>,
): IndexMap {
  const called = importsOf(made, "function");
  const read = importsOf(made, "global");
  return (space, index) => {
    if (space === "type") return own.types.length + index;
    if (space === "global") return known(globals, read[index]!.name);
    if (space === "function")
      return index < called.length
        ? known(functions, relayedFunction(`@${called[index]!.name}`))
        : index + own.imports.length - called.length;
    // The only memory and the only table.
    return index;
  };
}

/** What LLVM's object has no use for: the names of functions, and the sections that others added. */
function withOtherSections(
  joined: Uint8Array,
  module: NativeModule,
  names: ModuleNames,
  places: ReadonlyMap<string, number>,
): Uint8Array {
  let binary = joined;
  for (const { name, payload } of readCustomSections(module.bytes, "the module"))
    if (!OUTDATED.has(name)) binary = withCustomSection(binary, name, payload);
  if (module.names.size === 0) return binary;
  const original = new Map([...module.names].map(([index, name]) => [names.functionName(index), name]));
  // A function that LLVM split or copied keeps the name of the one it comes from in front.
  const named = [...places].flatMap(([text, index]) => {
    const name = original.get(/^@fn_\w*(?:\.general)?\.\d+/.exec(text)?.[0] ?? "");
    return name === undefined ? [] : [[index, name] as const];
  });
  const enc = new WasmEncoder();
  enc.bytes(binary);
  writeFunctionNames(new Map(named.sort(([one], [other]) => one - other)), enc);
  return enc.finish();
}

const EMPTY: ParsedObject = {
  name: "",
  types: [],
  imports: [],
  functions: [],
  tables: [],
  memories: [],
  globals: [],
  exports: [],
  elements: [],
  tags: [],
  code: [],
  data: [],
  symbols: [],
  relocations: new Map(),
};
