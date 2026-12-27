// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8635) A library that is compiled once and carried by each program on top of it. It is a WebAssembly module of its
// own, and what the compiler has to know about it is in a custom section of that module.

import type { LibraryPart } from "../backend/linear/library-part.js";
import { appendModule } from "../emit/append-module.js";
import { emitBinary, type ModuleStart } from "../emit/binary.js";
import { readCustomSections, withCustomSection } from "../emit/wasm-sections.js";
import type { WasmModule } from "../ir/types.js";
import { bytesDigest, fnv1a64 } from "../shared/contracts/text-digest.js";
import type { PhysicalModulePrefix, PrefixResource } from "../wasm/physical/module-prefix.js";
import { neutralProgram } from "../wasm/physical/neutral-program.js";
import { shareLocals } from "../wasm/physical/shared-locals.js";
import { gcProgram } from "../wasm/physical/neutral-to-gc.js";
import { packModule, unpackModule } from "../wasm/physical/packed-code.js";
import { toGcModule } from "../wasm/physical/packed-gc-form.js";
import { indexPhysicalTypes } from "../wasm/physical/type-layout.js";
import { releaseOwnedFunctions } from "../wasm/physical/owned-function-data.js";
import { HOST_SLOTS, onHostSlots, withHostSlots } from "../runtime/platform/embedder/host-services.js";
import { type LibraryLinks, linksOf, reachedFunctions } from "./library-links.js";
import type { IrLibraryDriverResult } from "./ir-program-result.js";
import { LibraryBodies } from "./library-bodies.js";
import { widenNonDefaultableTypes } from "./output.js";

export interface CompiledLibrary {
  readonly prefix: PhysicalModulePrefix;
  /** The library's own module, without the custom section. */
  readonly module: Uint8Array;
  readonly links: LibraryLinks;
  /** What programs for linear memory take instead of the module. Without it, the library is for WasmGC only. */
  readonly bodies?: LibraryBodies;
  /**
   * How many of its slots its functions ask (`withHostSlots`). Without it, the library has none, and is for programs that
   * ask no host.
   */
  readonly slots?: number;
  /** How many of them at most a program asks, where the one who supplies the library knows. */
  readonly neededSlots?: number;
  /** Whether a program holds only the functions it can reach: neither it nor the library picks a built-in by a value. */
  readonly onlyReached?: boolean;
  /** The names it defines on the global object, where the one who supplies it knows them. */
  readonly globals?: readonly string[];
}

const SECTION_NAME = "js2.library";
/** Changes with the meaning of the section. */
const FORMAT = 5;

interface LibraryUses {
  /** Its programs may ask their host for the time, which they cannot on any other library. */
  readonly asksHost: boolean;
  /** Its programs can be for linear memory too. They ask no host. */
  readonly besideLinear: boolean;
}

export function presentLibrary(
  { prefix, module }: Extract<IrLibraryDriverResult, { kind: "library" }>,
  { asksHost, besideLinear }: LibraryUses,
): CompiledLibrary {
  if (asksHost && besideLinear) throw new Error("a library for linear memory cannot ask its host for the time");
  const output = releaseOwnedFunctions(module);
  widenNonDefaultableTypes(output);
  const program = shareLocals(packModule(neutralProgram(output), false, "neutral"));
  // The next step changes the code.
  const bodies = besideLinear ? LibraryBodies.of(unpackModule(program)) : undefined;
  const finished = gcProgram(unpackModule(toGcModule(program)));
  const links = linksOf(prefix, finished);
  if (!asksHost)
    return {
      prefix,
      module: emitBinary(finished),
      links,
      bodies,
    };
  const { module: slotted, slots } = withHostSlots(finished, new Set(links.functions.flat()));
  return { prefix: withEntriesOf(slotted, prefix), module: emitBinary(slotted), links, slots };
}

const countOf = ({ resources }: PhysicalModulePrefix, kind: PrefixResource["kind"]): number =>
  resources.filter((resource) => resource.kind === kind).length;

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

export interface ProgramOnLibrary {
  readonly module: WasmModule;
  readonly library: CompiledLibrary;
  /** The positions of the library's functions it can reach; without them, it may reach each. */
  readonly reached?: ReadonlySet<number>;
}

/**
 * `program` on `library`, with the imports by which that asks the host. Both wait for a timer in the same way, so both or
 * none may ask (`asksHost`).
 */
export function putOnLibrary(program: WasmModule, library: CompiledLibrary, asksHost: boolean): ProgramOnLibrary {
  const { links, onlyReached, slots, neededSlots = HOST_SLOTS } = library;
  if (asksHost !== (slots !== undefined))
    throw new Error(
      asksHost
        ? "the program may ask its host for the time, and the compiled library cannot"
        : "the compiled library may ask its host for the time, and the program has none",
    );
  const reached = onlyReached ? reachedFunctions(program, links) : undefined;
  const module = slots === undefined ? program : onHostSlots(program, Math.min(slots, neededSlots));
  return { module, library, reached };
}

/** How many of its functions stand for the host's. */
const slotFunctions = ({ slots }: CompiledLibrary): number => (slots === undefined ? 0 : HOST_SLOTS);

/** Where the entries of a program begin that is on `library`, its functions counted with its imports. */
export function startBehindLibrary(library: CompiledLibrary): ModuleStart {
  const { prefix } = library;
  return {
    types: prefix.types.length,
    functions: slotFunctions(library) + countOf(prefix, "function"),
    tags: countOf(prefix, "tag"),
    globals: countOf(prefix, "global"),
    declaredFuncRefs: prefix.declaredFuncRefs.length,
  };
}

/** The same for the linear backend, which counts the types of a group one by one. */
export const libraryPart = ({ prefix, bodies }: CompiledLibrary): LibraryPart => ({
  types: indexPhysicalTypes(prefix.types).entries.length,
  functions: countOf(prefix, "function"),
  globals: countOf(prefix, "global"),
  kept: bodies?.kept,
});

/** The module of a program on `library`: the library's entries, and after them the program's. */
export function emitOnLibrary({ module: program, library, reached }: ProgramOnLibrary): Uint8Array {
  const first = slotFunctions(library);
  const imported = program.imports.length;
  const start = startBehindLibrary(library);
  const end = start.functions;
  const kept = reached && new Set([...Array(first).keys(), ...[...reached].map((position) => first + position)]);
  // A function that is left out has no body in the module and no name.
  const functions = kept
    ? program.functions.map((fn, position) =>
        imported + position >= end || kept.has(imported + position) ? fn : { ...fn, name: "" },
      )
    : program.functions;
  const rest = emitBinary({ ...program, functions }, { ...start, functions: end - imported });
  return appendModule(library.module, rest, { kept, imported });
}

/** The custom section: a line with the format and the digest of all the rest, one with the prefix, then the bodies. */
const HEAD = /^(\d+) ([0-9a-f]+)\n/;

const digestOf = (module: Uint8Array, text: string): string => bytesDigest(module) + fnv1a64(text);

export function encodeLibrary({ prefix, module, links, slots, bodies }: CompiledLibrary): Uint8Array {
  const text = [JSON.stringify({ prefix, links, slots }), ...(bodies ? [bodies.text] : [])].join("\n");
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
  const text = record.slice(head!.length);
  if (digest !== digestOf(module, text)) throw new Error("the compiled library is damaged");
  const [prefix, bodies] = text.split("\n");
  return {
    ...(JSON.parse(prefix!) as Pick<CompiledLibrary, "prefix" | "links" | "slots">),
    module,
    bodies: bodies === undefined ? undefined : new LibraryBodies(bodies),
  };
}
