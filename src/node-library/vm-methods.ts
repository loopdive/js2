// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { moduleUsesOf } from "./outline.js";
import { importsVm } from "./shipped-modules.js";
import type { ts } from "../ts-api.js";

export const VM_METHODS: ReadonlySet<string> = new Set([
  "runInNewContext",
  "isContext",
  "createContext",
  "runInContext",
]);

/** A require of an optional, unavailable module must still fail at that
 * require, even in a file that never executes. Only use the private vm
 * module for the members it supplies. The join checks individual calls. */
export function linksVm(specifier: string, source: ts.SourceFile | undefined): boolean {
  if (!source || !importsVm(specifier)) return false;
  const members = moduleUsesOf(source.fileName, source.text).get(specifier);
  return (
    !!members &&
    members !== "all" &&
    members.size > 0 &&
    [...members].every((name) => VM_METHODS.has(name) || (name === "constants" && members.has("createContext")))
  );
}
