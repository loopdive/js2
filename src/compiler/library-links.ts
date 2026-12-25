// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9366) Which functions of a compiled library a program on it can reach. The realm's set-up refers to every built-in,
// so that alone keeps nothing out: a built-in's algorithm counts as reached where other code names the built-in.

import type { Instr } from "../wasm/model/instructions.js";
import { walkInstructionDag } from "../wasm/model/instruction-walk.js";
import type { PhysicalModulePrefix } from "../wasm/physical/module-prefix.js";
import type { PhysicalModuleStorage } from "../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../wasm/physical/validate-module.js";
import {
  completeRow,
  NATIVE_REALM_CATALOG,
  type NativeRealmProperty,
} from "../runtime/contracts/native-realm-catalog.js";
import { propertyFunctions } from "../ir/program/native-realm-requirements.js";

/** A function by its index, a global by the complement of its index. */
type Entry = number;

export interface LibraryLinks {
  /** What each entry refers to, with the algorithms that come with it. */
  readonly functions: readonly (readonly Entry[])[];
  readonly globals: readonly (readonly Entry[])[];
  /** The algorithms of the built-ins that code can obtain where it refers to an entry: a key's text, or a built-in. */
  readonly brought: readonly (readonly [Entry, readonly Entry[]])[];
}

/** The realm's own functions. They refer to its built-ins to make and to tell them, and run none of them for that. */
const REALM = "native-realm:builtins:";
const SELECTION = "native-realm:source-objects:js.object.intrinsic";
const CALLER = "__realm_builtin_caller";
const ALGORITHM = "__realm_builtin:";
const TEXT = "native-string-values:v1:u16:";

function entriesIn(module: PhysicalModuleStorage, instrs: readonly Instr[]): Entry[] {
  const found = new Set<Entry>();
  walkInstructionDag(instrs, (instr) => {
    if ("funcIdx" in instr) found.add(physicalFunctionIndex(module, instr.funcIdx));
    else if (instr.op === "global.get" || instr.op === "global.set") found.add(~instr.index);
  });
  return [...found];
}

/** The string keys under which the realm holds each function, and undefined for one it holds under a symbol too. */
function keysOfFunctions(): Map<string, Set<string> | undefined> {
  const keys = new Map<string, Set<string> | undefined>();
  const add = (property: NativeRealmProperty) => {
    for (const id of propertyFunctions(property)) {
      const known = keys.has(id) ? keys.get(id) : new Set<string>();
      keys.set(id, property.key.kind === "string" ? known?.add(property.key.value) : undefined);
    }
  };
  for (const row of NATIVE_REALM_CATALOG.intrinsics) {
    row.properties.forEach(add);
    completeRow(row.id)?.properties.forEach(add);
  }
  return keys;
}

export function linksOf({ resources }: PhysicalModulePrefix, module: PhysicalModuleStorage): LibraryLinks {
  const functions = resources.filter((resource) => resource.kind === "function");
  const globals = resources.filter((resource) => resource.kind === "global");
  const entryOf = new Map([
    ...functions.map(({ key }, index) => [key, index] as const),
    ...globals.map(({ key }, index) => [key, ~index] as const),
  ]);
  const algorithms = new Map(
    functions.flatMap(({ name }, index) => (name.startsWith(ALGORITHM) ? [[name.slice(ALGORITHM.length), index]] : [])),
  );
  const brought = new Map<Entry, Entry[]>();
  const conditional = new Set<Entry>();
  for (const [id, keys] of keysOfFunctions()) {
    const algorithm = algorithms.get(id);
    if (algorithm === undefined || keys === undefined) continue;
    const names = [`${REALM}${id}:getter`, `${REALM}${id}:singleton`, ...[...keys].map((key) => TEXT + key)];
    const entries = names.map((name) => entryOf.get(name));
    if (entries.includes(undefined)) continue;
    conditional.add(algorithm);
    for (const entry of entries) brought.set(entry!, [...(brought.get(entry!) ?? []), algorithm]);
  }
  const links = { functions: [], globals: [], brought: [...brought] };
  const isRealm = ({ key, name }: { key: string; name: string }) =>
    key.startsWith(REALM) || key === SELECTION || name === CALLER;
  return {
    ...links,
    functions: functions.map((fn, index) => {
      const entries = entriesIn(module, module.functions[index]!.body);
      return isRealm(fn) ? entries.filter((entry) => !conditional.has(entry)) : withBrought(entries, brought);
    }),
    globals: module.globals.map(({ init }) => entriesIn(module, init)),
  };
}

const withBrought = (entries: readonly Entry[], brought: ReadonlyMap<Entry, readonly Entry[]>): Entry[] => [
  ...new Set(entries.flatMap((entry) => [entry, ...(brought.get(entry) ?? [])])),
];

/** The functions of the library that `program` can reach, whose own entries come after the library's. */
export function reachedFunctions(program: PhysicalModuleStorage, links: LibraryLinks): ReadonlySet<number> {
  const own = [
    ...program.functions.slice(links.functions.length).map(({ body }) => body),
    ...program.globals.slice(links.globals.length).map(({ init }) => init),
  ].flatMap((instrs) => entriesIn(program, instrs));
  const shown = program.exports.flatMap(({ desc }) =>
    desc.kind === "func" ? [physicalFunctionIndex(program, desc.index)] : desc.kind === "global" ? [~desc.index] : [],
  );
  const start = program.startFuncIdx === undefined ? [] : [physicalFunctionIndex(program, program.startFuncIdx)];
  const waiting = withBrought([...own, ...shown, ...start], new Map(links.brought));
  const reached = new Set<Entry>();
  for (let entry = waiting.pop(); entry !== undefined; entry = waiting.pop()) {
    if (reached.has(entry)) continue;
    reached.add(entry);
    waiting.push(...((entry < 0 ? links.globals[~entry] : links.functions[entry]) ?? []));
  }
  return new Set([...reached].filter((entry) => entry >= 0));
}
