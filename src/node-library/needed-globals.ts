// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10798) Globals that js2 has of its own, in part, and Node's library in full. */
import type { NodeImport } from "./module-files.js";

/**
 * `imports`, where those that stand for globals of the module `id` are left out unless the program needs Node's. `decide`
 * gets these, and whether a file imports the module by its name.
 */
export function globalsAsNeeded<Import extends NodeImport>(
  imports: readonly Import[],
  id: string,
  decide: (globals: readonly Import[], isImported: boolean) => boolean,
): readonly Import[] {
  const isGlobal = (taking: Import): boolean => taking.id === id && typeof taking.place === "string";
  const globals = imports.filter(isGlobal);
  if (globals.length === 0) return imports;
  const isImported = imports.some((taking) => taking.id === id && !isGlobal(taking) && !taking.typeOnly);
  return decide(globals, isImported) ? imports : imports.filter((taking) => !isGlobal(taking));
}
