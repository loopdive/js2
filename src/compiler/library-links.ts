// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9366) Which functions of a compiled library a program on it can reach. The realm's set-up refers to every built-in,
// so that alone keeps nothing out: a built-in's algorithm counts as reached where other code names the built-in.

import { type AnyInstr, walkInstructionDag } from "../wasm/model/instruction-walk.js";
import type { PhysicalModulePrefix, PrefixResource } from "../wasm/physical/module-prefix.js";
import type { PhysicalModuleStorage } from "../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../wasm/physical/validate-module.js";
import {
  completeRow,
  NATIVE_REALM_CATALOG,
  type NativeRealmProperty,
} from "../runtime/contracts/native-realm-catalog.js";
import { builtinFunctionName, REALM_BUILTIN_CALLER_NAME } from "../ir/program/dynamic-realm-calls.js";
import { propertyFunctions } from "../ir/program/native-realm-requirements.js";

/** A function by its index, a global by the complement of its index. */
type Entry = number;
type NamedEntry = Extract<PrefixResource, { readonly name: string }>;

export interface LibraryLinks {
  /** What each entry refers to, with the algorithms that come with it. */
  readonly functions: readonly (readonly Entry[])[];
  readonly globals: readonly (readonly Entry[])[];
  /** The algorithms of the built-ins that code can obtain where it refers to an entry: a key's text, or a built-in. */
  readonly brought: readonly (readonly [Entry, readonly Entry[]])[];
}

/** The keys under which `native-builtin-functions.ts` and `native-string-values.ts` reserve what is asked for here. */
const REALM = "native-realm:builtins:";
const SELECTION = "native-realm:source-objects:js.object.intrinsic";
const TEXT = "native-string-values:v1:u16:";

/** The realm's own functions refer to its built-ins to make and to tell them, and run none of them for that. */
const isRealm = ({ key, name }: NamedEntry): boolean =>
  key.startsWith(REALM) || key === SELECTION || name === REALM_BUILTIN_CALLER_NAME;

/** A module of either form: its functions may be neutral. */
type AnyModule = PhysicalModuleStorage<AnyInstr>;

function entriesIn(module: AnyModule, instrs: readonly AnyInstr[]): Entry[] {
  const found = new Set<Entry>();
  walkInstructionDag(instrs, (instr) => {
    if ("funcIdx" in instr) found.add(physicalFunctionIndex(module, instr.funcIdx));
    else if (instr.op === "function.value") found.add(physicalFunctionIndex(module, instr.function));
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

/** The entries that name a built-in, each with the algorithms of those it names. */
function broughtAlgorithms(functions: readonly NamedEntry[], globals: readonly NamedEntry[]): Map<Entry, Entry[]> {
  const entryOf = new Map([
    ...functions.map(({ key }, index) => [key, index] as const),
    ...globals.map(({ key }, index) => [key, ~index] as const),
  ]);
  const functionOf = new Map(functions.map(({ name }, index) => [name, index]));
  const brought = new Map<Entry, Entry[]>();
  for (const [id, keys] of keysOfFunctions()) {
    const algorithm = functionOf.get(builtinFunctionName(id));
    if (algorithm === undefined || keys === undefined) continue;
    const names = [`${REALM}${id}:getter`, `${REALM}${id}:singleton`, ...[...keys].map((key) => TEXT + key)];
    const entries = names.map((name) => entryOf.get(name));
    // A key whose text the library does not hold: a program makes that itself, and nothing here would tell.
    if (entries.includes(undefined)) continue;
    for (const entry of entries) brought.set(entry!, [...(brought.get(entry!) ?? []), algorithm]);
  }
  return brought;
}

export function linksOf({ resources }: PhysicalModulePrefix, module: PhysicalModuleStorage): LibraryLinks {
  const functions = resources.filter((resource) => resource.kind === "function");
  const brought = broughtAlgorithms(
    functions,
    resources.filter((resource) => resource.kind === "global"),
  );
  const conditional = new Set([...brought.values()].flat());
  return {
    brought: [...brought],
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

/** The entries that `program` itself refers to, whose own come after the library's. */
export function namedEntries(program: AnyModule, links: LibraryLinks): readonly Entry[] {
  const own = [
    ...program.functions.slice(links.functions.length).map(({ body }) => body),
    ...program.globals.slice(links.globals.length).map(({ init }) => init),
  ].flatMap((instrs) => entriesIn(program, instrs));
  const shown = program.exports.flatMap(({ desc }) =>
    desc.kind === "func" ? [physicalFunctionIndex(program, desc.index)] : desc.kind === "global" ? [~desc.index] : [],
  );
  const start = program.startFuncIdx === undefined ? [] : [physicalFunctionIndex(program, program.startFuncIdx)];
  return [...own, ...shown, ...start];
}

/** The functions of the library that `program` can reach. `obtainsAll`: it may pick a built-in by a value. */
export function reachedFunctions(program: AnyModule, links: LibraryLinks, obtainsAll = false): ReadonlySet<number> {
  const waiting = withBrought(namedEntries(program, links), new Map(links.brought));
  if (obtainsAll) waiting.push(...links.brought.flatMap(([, algorithms]) => algorithms));
  const reached = new Set<Entry>();
  for (let entry = waiting.pop(); entry !== undefined; entry = waiting.pop()) {
    if (reached.has(entry)) continue;
    reached.add(entry);
    waiting.push(...((entry < 0 ? links.globals[~entry] : links.functions[entry]) ?? []));
  }
  return new Set([...reached].filter((entry) => entry >= 0));
}
