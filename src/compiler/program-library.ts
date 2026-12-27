// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8635) A library that is compiled once and carried by each program on top of it. It is a WebAssembly module of its
// own, and what the compiler has to know about it is in a custom section of that module.

import { appendModule } from "../emit/append-module.js";
import { emitBinary } from "../emit/binary.js";
import { readCustomSections, withCustomSection } from "../emit/wasm-sections.js";
import type { WasmModule } from "../ir/types.js";
import { bytesDigest, fnv1a64 } from "../shared/contracts/text-digest.js";
import type { PhysicalModulePrefix, PrefixResource } from "../wasm/physical/module-prefix.js";
import { neutralProgram } from "../wasm/physical/neutral-program.js";
import { shareLocals } from "../wasm/physical/shared-locals.js";
import { gcProgram } from "../wasm/physical/neutral-to-gc.js";
import { releaseOwnedFunctions } from "../wasm/physical/owned-function-data.js";
import { HOST_SLOTS, onHostSlots, withHostSlots } from "../runtime/platform/embedder/host-services.js";
import { COMMAND_SLOTS, onCommandSlots, withCommandSlots } from "../runtime/platform/wasi/command-module.js";
import { type LibraryLinks, linksOf, reachedFunctions } from "./library-links.js";
import type { IrLibraryDriverResult } from "./ir-program-result.js";
import { LibraryBodies } from "./library-bodies.js";
import type { CompileEnvironment } from "../target-profile.js";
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
  /** (#10012) Whether it is for WASI commands. Its programs ask the system by all the slots of such a library. */
  readonly isForCommands?: boolean;
  /** How many of them at most a program asks, where the one who supplies the library knows. */
  readonly neededSlots?: number;
  /**
   * Whether a program holds only the functions it can reach: neither it nor the library picks a built-in by a value. The
   * links do not tell what the functions of a library for commands reach that ask the system.
   */
  readonly onlyReached?: boolean;
  /** The names it defines on the global object, where the one who supplies it knows them. */
  readonly globals?: readonly string[];
}

const SECTION_NAME = "js2.library";
/** Changes with the meaning of the section. */
const FORMAT = 6;

/** Whom its programs may ask: whoever embeds them for the time, or the system of a WASI command. */
type LibraryHost = "none" | "embedder" | "system";

export const hostFor = (environment: CompileEnvironment, { hostServices }: { hostServices?: boolean }): LibraryHost =>
  environment === "wasi" ? "system" : hostServices ? "embedder" : "none";

interface LibraryUses {
  readonly host: LibraryHost;
  /** Its programs can be for linear memory too. They ask no host. */
  readonly besideLinear: boolean;
}

export function presentLibrary(
  { prefix, module }: Extract<IrLibraryDriverResult, { kind: "library" }>,
  { host, besideLinear }: LibraryUses,
): CompiledLibrary {
  if (host !== "none" && besideLinear) throw new Error("a library for linear memory cannot ask its host");
  const output = releaseOwnedFunctions(module);
  widenNonDefaultableTypes(output);
  const program = shareLocals(neutralProgram(output));
  const finished = gcProgram(program);
  const links = linksOf(prefix, finished);
  if (host === "none")
    return {
      prefix,
      module: emitBinary(finished),
      links,
      bodies: besideLinear ? LibraryBodies.of(program) : undefined,
    };
  const isForCommands = host === "system";
  const { module: slotted, slots } = isForCommands
    ? { module: withCommandSlots(finished), slots: COMMAND_SLOTS }
    : withHostSlots(finished, new Set(links.functions.flat()));
  const first = slotsBefore({ slots, isForCommands });
  return { prefix: withEntriesOf(slotted, first, prefix), module: emitBinary(slotted), links, slots, isForCommands };
}

/** How many functions of the library's module are slots. */
const slotsBefore = ({ slots, isForCommands }: Pick<CompiledLibrary, "slots" | "isForCommands">): number => {
  if (slots === undefined) return 0;
  return isForCommands ? COMMAND_SLOTS : HOST_SLOTS;
};

const countOf = ({ resources }: PhysicalModulePrefix, kind: PrefixResource["kind"]): number =>
  resources.filter((resource) => resource.kind === kind).length;

/** `prefix` with the types, functions and globals that `module` got behind its own and its `first` functions. */
function withEntriesOf(
  { types, functions, globals }: WasmModule,
  first: number,
  prefix: PhysicalModulePrefix,
): PhysicalModulePrefix {
  const key = (name: string) => `host-slots:${name}`;
  const added = [
    ...functions
      .slice(first + countOf(prefix, "function"))
      .map(({ name, typeIdx }): PrefixResource => ({ key: key(name), kind: "function", name, typeIdx })),
    ...globals
      .slice(countOf(prefix, "global"))
      .map(({ name, type, mutable }): PrefixResource => ({ key: key(name), kind: "global", name, type, mutable })),
  ];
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
 * `program` on `library`, with the imports by which that asks the host. Both wait for a timer in the same way, so both
 * have the same one.
 */
export function putOnLibrary(program: WasmModule, library: CompiledLibrary, host: LibraryHost): ProgramOnLibrary {
  const { links, onlyReached, slots, neededSlots = HOST_SLOTS } = library;
  const libraryHost = hostOf(library);
  if (host !== libraryHost)
    throw new Error(`the program asks ${ASKED[host]}, and the compiled library ${ASKED[libraryHost]}`);
  const reached = onlyReached ? reachedFunctions(program, links) : undefined;
  if (slots === undefined) return { module: program, library, reached };
  const module = host === "system" ? onCommandSlots(program) : onHostSlots(program, Math.min(slots, neededSlots));
  return { module, library, reached };
}

const ASKED = { embedder: "its embedder for the time", system: "the system", none: "no host" } as const;

const hostOf = ({ slots, isForCommands }: CompiledLibrary): LibraryHost =>
  slots === undefined ? "none" : isForCommands ? "system" : "embedder";

/** The module of a program on `library`: the library's entries, and after them the program's. */
export function emitOnLibrary({ module: program, library, reached }: ProgramOnLibrary): Uint8Array {
  const { prefix, module } = library;
  const first = slotsBefore(library);
  const imported = program.imports.length;
  const end = first + countOf(prefix, "function");
  const kept = reached && new Set([...Array(first).keys(), ...[...reached].map((position) => first + position)]);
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

/** The custom section: a line with the format and the digest of all the rest, one with the prefix, then the bodies. */
const HEAD = /^(\d+) ([0-9a-f]+)\n/;

const digestOf = (module: Uint8Array, text: string): string => bytesDigest(module) + fnv1a64(text);

export function encodeLibrary({ prefix, module, links, slots, isForCommands, bodies }: CompiledLibrary): Uint8Array {
  const text = [JSON.stringify({ prefix, links, slots, isForCommands }), ...(bodies ? [bodies.text] : [])].join("\n");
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
    ...(JSON.parse(prefix!) as Pick<CompiledLibrary, "prefix" | "links" | "slots" | "isForCommands">),
    module,
    bodies: bodies === undefined ? undefined : new LibraryBodies(bodies),
  };
}
