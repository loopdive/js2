// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Where each module's functions, memories, globals and so on end up in the linked module.
 *
 * The definitions of one module get consecutive indices, so a range says whose they are. An import becomes the
 * definition that resolves it, or stays an import from the host.
 */

import type { IndexMap, IndexSpace } from "./instructions.js";
import {
  SYMBOL_UNDEFINED,
  SYMTAB_EVENT,
  SYMTAB_FUNCTION,
  SYMTAB_GLOBAL,
  SYMTAB_TABLE,
  type ImportEntry,
  type ParsedObject,
} from "./reader.js";
import type { Resolution } from "./resolver.js";

/** By the number that imports and exports use for a kind. */
export const IMPORT_SPACES = ["function", "table", "memory", "global", "tag"] as const;
type ImportSpace = (typeof IMPORT_SPACES)[number];

const SYMBOL_SPACES = new Map<number, ImportSpace>([
  [SYMTAB_FUNCTION, "function"],
  [SYMTAB_TABLE, "table"],
  [SYMTAB_GLOBAL, "global"],
  [SYMTAB_EVENT, "tag"],
]);

export interface IndexRange {
  first: number;
  count: number;
}

/** A function that only stands for an import: every reference goes to that import instead. */
export interface Placeholder {
  function: number;
  module: string;
  name: string;
}

export interface ModuleLayout {
  name: string;
  /** What the module defines, as indices of the linked module. */
  owned: Record<IndexSpace, IndexRange>;
  /** The linked index of each function it exports. */
  exports: Map<string, number>;
  /** The function it wants to run when the module is instantiated. */
  start?: number;
  map: IndexMap;
}

interface HostImport {
  module: ModuleLayout;
  entry: ImportEntry;
}

export interface LinkLayout {
  modules: ModuleLayout[];
  /** Imports that the host has to provide, in their final order. */
  hostImports: HostImport[];
}

export function layoutModules(parsed: readonly ParsedObject[], resolution: Resolution): LinkLayout {
  const imported = parsed.map((_, module) => importsBySpace(parsed, module, resolution));
  const indices = parsed.map(() => new Map<string, number>());
  const modules = parsed.map(({ name }, module) => emptyLayout(name, indices[module]!));
  const hostImports: HostImport[] = [];
  const next = { type: 0, function: 0, table: 0, memory: 0, global: 0, tag: 0, element: 0, data: 0 };
  const eachImport = (visit: (module: number, space: ImportSpace, index: number, entry: ResolvedImport) => void) =>
    imported.forEach((spaces, module) => {
      for (const space of IMPORT_SPACES) spaces[space].forEach((entry, index) => visit(module, space, index, entry));
    });

  eachImport((module, space, index, { entry, target }) => {
    if (target) return;
    indices[module]!.set(key(space, index), next[space]++);
    hostImports.push({ module: modules[module]!, entry });
  });
  parsed.forEach((obj, module) => {
    for (const [space, count] of definitionCounts(obj)) {
      const importCount = space in imported[module]! ? imported[module]![space as ImportSpace].length : 0;
      modules[module]!.owned[space] = { first: next[space], count };
      for (let i = 0; i < count; i++) indices[module]!.set(key(space, importCount + i), next[space]++);
    }
  });
  eachImport((module, space, index, { target }) => {
    if (target) indices[module]!.set(key(space, index), modules[target.targetModule]!.map(space, target.targetIndex));
  });
  parsed.forEach(({ exports, start }, module) => {
    const layout = modules[module]!;
    for (const { name, kind, index } of exports) {
      if (IMPORT_SPACES[kind] === "function") layout.exports.set(name, layout.map("function", index));
    }
    if (start !== undefined) layout.start = layout.map("function", start);
  });
  return { modules, hostImports };
}

/** The layout of one module whose placeholders become imports in front of its own functions. */
export function layoutWithImports(obj: ParsedObject, placeholders: readonly Placeholder[]): LinkLayout {
  const firstImport = obj.imports.length;
  const imports = placeholders.map(
    ({ function: index, module, name }): ImportEntry => ({
      module,
      name,
      kind: IMPORT_SPACES.indexOf("function"),
      typeIdx: obj.functions[index]!.typeIdx,
    }),
  );
  if (firstImport > 0) throw new Error(`"${obj.name}" has imports beside its placeholders`);
  const indices = new Map<string, number>();
  const layout = emptyLayout(obj.name, indices);
  for (const [space, count] of definitionCounts(obj)) {
    const first = space === "function" ? imports.length : 0;
    layout.owned[space] = { first, count };
    for (let i = 0; i < count; i++) indices.set(key(space, i), first + i);
  }
  placeholders.forEach(({ function: index }, i) => indices.set(key("function", index), i));
  return { modules: [layout], hostImports: imports.map((entry) => ({ module: layout, entry })) };
}

const key = (space: IndexSpace, index: number) => `${space} ${index}`;

function emptyLayout(name: string, indices: ReadonlyMap<string, number>): ModuleLayout {
  return {
    name,
    owned: {} as ModuleLayout["owned"],
    exports: new Map(),
    map: (space, index) => {
      const mapped = indices.get(key(space, index));
      if (mapped === undefined) throw new Error(`Module "${name}" has no ${space} ${index}`);
      return mapped;
    },
  };
}

/** How many entries of each space the module defines itself. */
export function definitionCounts(obj: ParsedObject): [IndexSpace, number][] {
  return [
    ["type", obj.types.length],
    ["function", obj.functions.length],
    ["table", obj.tables.length],
    ["memory", obj.memories.length],
    ["global", obj.globals.length],
    ["tag", obj.tags.length],
    ["element", obj.elements.length],
    ["data", obj.data.length],
  ];
}

interface ResolvedImport {
  entry: ImportEntry;
  target?: { targetModule: number; targetIndex: number };
}

/** An import resolves by its symbol, or by the name of a linked module and one of its exports. */
function importsBySpace(
  parsed: readonly ParsedObject[],
  module: number,
  resolution: Resolution,
): Record<ImportSpace, ResolvedImport[]> {
  const { imports: entries, symbols } = parsed[module]!;
  const imports: Record<ImportSpace, ResolvedImport[]> = { function: [], table: [], memory: [], global: [], tag: [] };
  for (const entry of entries) {
    const targetModule = parsed.findIndex(({ name }) => name === entry.module);
    const exported = parsed[targetModule]?.exports.find(({ name, kind }) => name === entry.name && kind === entry.kind);
    const space = imports[IMPORT_SPACES[entry.kind]!];
    // An env module can re-export its own env.memory import. Keep the
    // external binding for the reactor and resolve libraries to that slot.
    const reexport = targetModule === module && exported?.index === space.length;
    const target = exported && !reexport ? { targetModule, targetIndex: exported.index } : undefined;
    space.push({ entry, target });
  }
  symbols.forEach((symbol, index) => {
    const space = SYMBOL_SPACES.get(symbol.kind);
    const target = resolution.resolved.get(`${module}:${index}`);
    if (space && target && symbol.flags & SYMBOL_UNDEFINED) imports[space][symbol.index]!.target = target;
  });
  return imports;
}
