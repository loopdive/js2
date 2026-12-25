// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8635) A library that is compiled once and carried by each program on top of it. It is a WebAssembly module of its
// own, and what the compiler has to know about it is in a custom section of that module.

import { appendModule } from "../emit/append-module.js";
import { emitBinary } from "../emit/binary.js";
import { readCustomSections, withCustomSection } from "../emit/wasm-sections.js";
import { LIBRARY_STARTUP } from "../ir/prepared-program/program-startup-adapter.js";
import type { WasmModule } from "../ir/types.js";
import { bytesDigest, fnv1a64 } from "../shared/contracts/text-digest.js";
import type { PhysicalModulePrefix, PrefixResource } from "../wasm/physical/module-prefix.js";
import { neutralProgram } from "../wasm/physical/neutral-program.js";
import { shareLocals } from "../wasm/physical/shared-locals.js";
import { gcProgram } from "../wasm/physical/neutral-to-gc.js";
import { releaseOwnedFunctions } from "../wasm/physical/owned-function-data.js";
import {
  HOST_SLOTS,
  type LibraryWithSlots,
  onHostSlots,
  withHostSlots,
} from "../runtime/platform/embedder/host-services.js";
import { type LibraryLinks, linksOf, reachedFunctions } from "./library-links.js";
import type { IrLibraryDriverResult } from "./ir-program-result.js";
import { widenNonDefaultableTypes } from "./output.js";

export interface CompiledLibrary {
  readonly prefix: PhysicalModulePrefix;
  /** The library's own module, without the custom section. */
  readonly module: Uint8Array;
  readonly links: LibraryLinks;
  /** Of a library that asks its host for the time: the functions that do (`withHostSlots`). */
  readonly asks?: LibraryWithSlots<unknown>["asks"];
  /** Whether a program holds only the functions it can reach: neither it nor the library picks a built-in by a value. */
  readonly onlyReached?: boolean;
  /** Whether it never asks its host for the time of its own accord: only for a program that names what does. */
  readonly keepsNoTime?: boolean;
  /** The names it defines on the global object, where the one who supplies it knows them. */
  readonly globals?: readonly string[];
}

const SECTION_NAME = "js2.library";
/** Changes with the meaning of the section. */
const FORMAT = 3;

/** `asksHost`: its programs ask their host for the time, which stands still on any other library. */
export function presentLibrary(
  { prefix, module }: Extract<IrLibraryDriverResult, { kind: "library" }>,
  asksHost: boolean,
): CompiledLibrary {
  const output = releaseOwnedFunctions(module);
  widenNonDefaultableTypes(output);
  const finished = gcProgram(shareLocals(neutralProgram(output)));
  const links = linksOf(prefix, finished);
  if (!asksHost) return { prefix, module: emitBinary(finished), links };
  const { module: slotted, asks } = withHostSlots(finished);
  return { prefix: withEntriesOf(slotted, prefix), module: emitBinary(slotted), links, asks };
}

/** `prefix` with the types and globals that `module` got behind its own. */
function withEntriesOf({ types, globals }: WasmModule, prefix: PhysicalModulePrefix): PhysicalModulePrefix {
  const added = globals
    .slice(countOf(prefix, "global"))
    .map(
      ({ name, type, mutable }): PrefixResource => ({ key: `host-slots:${name}`, kind: "global", name, type, mutable }),
    );
  return {
    ...prefix,
    types: [...prefix.types, ...structuredClone(types.slice(prefix.types.length))],
    resources: [...prefix.resources, ...added],
  };
}

const countOf = ({ resources }: PhysicalModulePrefix, kind: PrefixResource["kind"]): number =>
  resources.filter((resource) => resource.kind === kind).length;

export interface ProgramOnLibrary {
  readonly module: WasmModule;
  readonly library: CompiledLibrary;
  /** The positions of the library's functions it can reach; without them, it may reach each. */
  readonly reached?: ReadonlySet<number>;
}

/**
 * `program` on `library`, with the imports by which that asks the host where the program may reach one that does. Both
 * wait for a timer in the same way, so both or none ask (`asksHost`).
 */
export function putOnLibrary(program: WasmModule, library: CompiledLibrary, asksHost: boolean): ProgramOnLibrary {
  const { prefix, links, onlyReached, keepsNoTime, asks } = library;
  const placed = { library, reached: onlyReached ? reachedFunctions(program, links) : undefined };
  if (asksHost !== (asks !== undefined)) throw new Error("the compiled library is for programs with another host");
  if (!asks) return { module: program, ...placed };
  const functions = prefix.resources.filter(({ kind }) => kind === "function");
  const startup = functions.findIndex(({ key }) => key === LIBRARY_STARTUP);
  const reached = reachedFunctions(program, links, keepsNoTime ? [startup] : []);
  if (asks.some(([position, slots]) => slots > HOST_SLOTS && reached.has(position)))
    throw new Error("a program on a compiled library asks its host for the time only");
  const needed = asks.map(([position, slots]) =>
    slots > HOST_SLOTS || (onlyReached && !reached.has(position)) ? 0 : slots,
  );
  return { module: onHostSlots(program, Math.max(0, ...needed)), ...placed };
}

/** The module of a program on `library`: the library's entries, and after them the program's. */
export function emitOnLibrary({ module: program, library, reached }: ProgramOnLibrary): Uint8Array {
  const { prefix, module, asks } = library;
  const slots = asks ? HOST_SLOTS : 0;
  const imported = program.imports.length;
  const end = slots + countOf(prefix, "function");
  const kept = reached && new Set([...Array(slots).keys(), ...[...reached].map((position) => slots + position)]);
  // A function that is left out has no body in the module and no name.
  const functions = kept
    ? program.functions.map((fn, position) =>
        imported + position >= end || kept.has(imported + position) ? fn : { ...fn, name: "" },
      )
    : program.functions;
  const rest = emitBinary(
    { ...program, functions },
    {
      types: prefix.types.length,
      functions: end - imported,
      tags: countOf(prefix, "tag"),
      globals: countOf(prefix, "global"),
      declaredFuncRefs: prefix.declaredFuncRefs.length,
    },
  );
  return appendModule(module, rest, { kept, imported });
}

/** The custom section: a line with the format and the digest of all the rest, then the prefix. */
const HEAD = /^(\d+) ([0-9a-f]+)\n/;

const digestOf = (module: Uint8Array, prefix: string): string => bytesDigest(module) + fnv1a64(prefix);

export function encodeLibrary({ prefix, module, links, asks }: CompiledLibrary): Uint8Array {
  const text = JSON.stringify({ prefix, links, asks });
  const record = `${FORMAT} ${digestOf(module, text)}\n${text}`;
  return withCustomSection(module, SECTION_NAME, new TextEncoder().encode(record));
}

/** A damaged file does not reach a program. */
export function decodeLibrary(stored: Uint8Array): CompiledLibrary {
  const section = readCustomSections(stored, "the compiled library").find(({ name }) => name === SECTION_NAME);
  if (!section) throw new Error("this module is not a compiled library");
  const record = new TextDecoder().decode(section.payload);
  const [head, format, digest] = HEAD.exec(record) ?? [""];
  if (format !== undefined && format !== String(FORMAT))
    throw new Error(`the compiled library has format ${format}, not ${FORMAT}`);
  const module = stored.slice(0, section.start);
  const prefix = record.slice(head!.length);
  if (digest !== digestOf(module, prefix)) throw new Error("the compiled library is damaged");
  return { ...(JSON.parse(prefix) as Pick<CompiledLibrary, "prefix" | "links" | "asks">), module };
}
