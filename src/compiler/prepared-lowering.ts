// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8446) A sealed Prepared program holds neutral operations. This is the one place that turns it into the form of its
// backend, which decides how objects are stored.
import type { CompileOptions } from "../index.js";
import { DROPPED, type StartModule, withEmptiedArray } from "../wasm/physical/started-module.js";
import { KEPT_INDEX_TEXTS } from "../runtime/wasmgc/values/string-index-key-body.js";
import { lowerToLinearMemory } from "../backend/linear/module-lowering.js";
import { trappingOnServices, withHostServices, withLibraryHosts } from "../runtime/platform/embedder/host-services.js";
import { askedPosition } from "../runtime/platform/host-functions.js";
import { withTextMemory } from "../runtime/platform/text-memory.js";
import { hostAreaEnd, toWasiCommand } from "../runtime/platform/wasi/command-module.js";
import { PAGE_EXCHANGE } from "../shared/contracts/page-abi.js";
import { finalizeInternalGcProgram, finalizeWithoutPasses } from "../backend/wasmgc/program/internal-gc-carriers.js";
import { type ColdRegionProfile, outlineColdRegions } from "../backend/wasmgc/program/outline-cold-regions.js";
import { orderProfiledFields } from "../backend/wasmgc/program/profiled-field-order.js";
import { artifactHash } from "./artifact-hash.js";
import { evaluateStartup } from "../backend/wasmgc/startup/evaluated-startup.js";
import { withStoredTexts } from "../backend/wasmgc/texts/stored-texts.js";
import { emitBinary } from "../emit/binary.js";
import { createEmptyModule, type WasmModule } from "../ir/types.js";
import { buildLimits } from "../shared/contracts/build-preference.js";
import type { LibraryModule } from "../shared/contracts/library-link.js";
import type { CompileTargetProfile } from "../target-profile.js";
import { emittedFunctionBodies } from "../wasm/code-immediates.js";
import { countStackDepth } from "../wasm/physical/count-stack-depth.js";
import type { LoweredInstr } from "../wasm/model/neutral-instructions.js";
import { neutralProgram } from "../wasm/physical/neutral-program.js";
import { encodableProgram, gcProgram } from "../wasm/physical/neutral-to-gc.js";
import { physicalFunctionIndex } from "../wasm/physical/validate-module.js";
import { shareLocals } from "../wasm/physical/shared-locals.js";
import type { NeutralProgram } from "./library-bodies.js";
import { emitPart } from "./linked-parts.js";
import { joinNeutralParts, storePart } from "./neutral-parts.js";
import { reachedFunctions } from "./library-links.js";
import {
  askedSlots,
  type CompiledLibrary,
  emitOnLibrary,
  hostFor,
  libraryEnd,
  type LibraryHost,
  libraryPart,
  putOnLibrary,
  withoutLibraryStart,
} from "./program-library.js";
import { emitBesideLibrary } from "./shared-library.js";
import { separateRegExp } from "./regexp-link.js";
import type { PreparedProfileOptions } from "./ir-program-presentation.js";

/** The hashes of the bodies a profile names, by function index. */
function profiledBodies(profile: ColdRegionProfile, raw: WasmModule<LoweredInstr>): Map<number, string> {
  const names = new Set(profile.functions.map(({ name }) => name));
  const hashes = new Map<number, string>();
  let index = 0;
  for (const body of names.size ? emittedFunctionBodies(emitBinary(raw)) : []) {
    if (names.has(raw.functions[index]!.name)) hashes.set(index, artifactHash(body));
    index++;
  }
  return hashes;
}

/** The objects of linear memory have no texts that grow in shared data. */
function withCopyingConcat(program: NeutralProgram): NeutralProgram {
  if (!program.copyingConcat) return program;
  const { concat, ...definition } = program.copyingConcat;
  const place = physicalFunctionIndex(program, concat);
  const functions = program.functions.map((fn, index) => (index === place ? { ...fn, ...definition } : fn));
  return { ...program, functions };
}

/** Linear memory takes the library's bodies, not its module, so the program is a whole one, with the parts before it. */
function onBodies(program: NeutralProgram, library: CompiledLibrary): NeutralProgram {
  const { bodies, prefix, part, links, onlyReached } = library;
  if (!bodies) throw new Error("the compiled library is for WasmGC only");
  const end = libraryEnd(prefix);
  const own = bodies.putInto(program, end.global);
  const whole = part?.earlier?.length ? joinNeutralParts(own, part.earlier, end) : own;
  const reached = reachedFunctions(whole, links, !onlyReached);
  // What nothing calls costs no time and asks no host.
  const functions = whole.functions.map((fn, index) =>
    index >= end.function || reached.has(index) ? fn : { ...fn, ...DROPPED },
  );
  return { ...whole, functions };
}

/** A part that linear memory gets with the last one. Nothing of it can run before, so there is no module to check. */
function keptPart(program: NeutralProgram, { prefix }: CompiledLibrary): LoweredPreparedProgram {
  const programPart = storePart(program, libraryEnd(prefix));
  return {
    module: createEmptyModule(),
    started: false,
    emitOnLibrary: () => ({ binary: programPart, programPart }),
  };
}

type LoweringOptions = PreparedProfileOptions & Pick<CompileOptions, "prefer" | "libraryLink">;

/** The library has had its passes, and a start ahead of time would be made again for each program. */
function lowerOnBodies(
  program: NeutralProgram,
  library: CompiledLibrary,
  { prefer, hostServices }: LoweringOptions,
): LoweredPreparedProgram {
  if (library.part?.isLast === false) return keptPart(program, library);
  const nestedCalls = askedPosition(program, PAGE_EXCHANGE) !== undefined;
  const whole = finalizeWithoutPasses(withCopyingConcat(onBodies(program, library)));
  const neutral = buildLimits(prefer).optimizes ? shareLocals(whole) : whole;
  const module = withTextMemory(lowerToLinearMemory(neutral, { nestedCalls, library: libraryPart(library) }));
  return { module: hostServices ? withLibraryHosts(gcProgram(module), askedSlots(library)) : module, started: false };
}

/** The program on a library that is finished already: the passes are for a closed module. */
function lowerOnModule(
  program: NeutralProgram,
  library: CompiledLibrary,
  host: LibraryHost,
  { prefer, libraryLink }: LoweringOptions,
): LoweredPreparedProgram {
  const whole = finalizeWithoutPasses(program);
  const module = gcProgram(encodableProgram(buildLimits(prefer).optimizes ? shareLocals(whole) : whole));
  if (libraryLink === "dynamic") {
    // The library serves programs that reach other functions, too.
    const beside = putOnLibrary(module, { ...library, onlyReached: false }, host);
    return { module: beside.module, started: false, emitOnLibrary: () => emitBesideLibrary(beside) };
  }
  const placed = putOnLibrary(module, library, host);
  return {
    module: placed.module,
    started: false,
    emitOnLibrary: () => (library.part ? emitPart(placed) : { binary: emitOnLibrary(placed) }),
  };
}

/** The passes over the closed program. `finish` answers the module that a profile names its places in. */
function optimizeProgram(
  program: NeutralProgram,
  backend: CompileTargetProfile["backend"],
  options: PreparedProfileOptions,
  finish: (passed: NeutralProgram) => WasmModule<LoweredInstr>,
): NeutralProgram {
  const { propertyReadProfiling: request, coldRegionProfile, fieldOrderProfile } = options;
  let passed = finalizeInternalGcProgram(
    program,
    request && { request, fingerprint: (baseline) => artifactHash(emitBinary(finish(baseline))) },
    options.experimentalCompactRecordParentCache !== false,
  );
  // A cold arm is named by its place among the emitted `if`s, which only the WasmGC form shares with the program.
  if (backend === "wasmgc" && coldRegionProfile?.schema === "wasmgc-cold-if-v1" && !passed.imports.length)
    passed = outlineColdRegions(passed, coldRegionProfile, profiledBodies(coldRegionProfile, finish(passed)));
  if (
    fieldOrderProfile &&
    !passed.imports.length &&
    request?.mode !== "instrument" &&
    options.truthinessProfiling?.mode !== "map"
  )
    passed = orderProfiledFields(passed, fieldOrderProfile);
  return passed;
}

/** `started`: whether the program's top-level code ran to its end just now, so that the module begins behind it. */
export interface LoweredPreparedProgram {
  readonly module: WasmModule<LoweredInstr>;
  readonly started: boolean;
  /**
   * Of a program on a library: the whole module, which `module` alone is not, or the program and the library beside it, or
   * one part of a program.
   */
  readonly emitOnLibrary?: () => {
    readonly binary: Uint8Array;
    readonly libraryModule?: LibraryModule;
    readonly programPart?: Uint8Array;
  };
  readonly regExpModule?: Uint8Array;
}

export function lowerPreparedProgram(
  mod: WasmModule,
  { backend, environment }: CompileTargetProfile,
  options: LoweringOptions,
  library?: CompiledLibrary,
  regExpSlots?: readonly number[],
): LoweredPreparedProgram {
  const emitted = neutralProgram(mod);
  const command = environment === "wasi";
  const separate = options.regExpLink === "separate";
  if (separate && (command || library || !regExpSlots))
    throw new Error("Separate RegExp needs a standalone Prepared program.");
  if (library) {
    if (command && backend === "linear")
      throw new Error("a WASI command for linear memory cannot be on a compiled library");
    const behind = library.part?.isFirst === false ? withoutLibraryStart(emitted, library) : emitted;
    return backend === "linear"
      ? lowerOnBodies(behind, library, options)
      : lowerOnModule(behind, library, hostFor(environment, options), options);
  }
  const program = backend === "linear" ? withCopyingConcat(emitted) : emitted;
  const nestedCalls = askedPosition(program, PAGE_EXCHANGE) !== undefined;
  const lower = (neutral: NeutralProgram, start?: StartModule): WasmModule<LoweredInstr> => {
    if (backend === "linear")
      return withTextMemory(
        lowerToLinearMemory(neutral, command ? { reserved: hostAreaEnd(neutral) } : { start, nestedCalls }),
      );
    const complete = encodableProgram(neutral);
    const lowered = start ? evaluateStartup(complete, start) : complete;
    // Another module that is joined with this one has data of its own, or none.
    return separate ? lowered : withStoredTexts(lowered, lowered !== complete);
  };
  // (#10080) The passes know functions by the shape of their code, and a frame is as large as its locals.
  const counted = (ready: NeutralProgram): NeutralProgram =>
    ready.stackOverflow === undefined ? ready : countStackDepth(ready, ready.stackOverflow);
  // (#9477) A program that runs once gains back neither the passes nor a start ahead of time.
  const { optimizes } = buildLimits(options.prefer);
  // (#8757) Behind every pass: one may add locals, or ask whether a local is written once. The profiles name this form.
  const finish = (passed: NeutralProgram, start?: StartModule): WasmModule<LoweredInstr> =>
    optimizes
      ? lower(counted(shareLocals(start ? withEmptiedArray(passed, KEPT_INDEX_TEXTS) : passed)), start)
      : lower(counted(passed));
  // What a caller asked to be told about property reads comes from those passes too.
  const passes = optimizes || options.propertyReadProfiling !== undefined;
  const passed = passes ? optimizeProgram(program, backend, options, finish) : finalizeWithoutPasses(program);
  const hidesTime = options.hideTime === true;
  // What a command does on starting is for its host to see, so it does not start now.
  if (command) return { module: toWasiCommand(gcProgram(finish(passed)), hidesTime), started: false };
  const services = options.hostServices;
  const start: StartModule = services ? (program) => startModule(trappingOnServices(gcProgram(program))) : startModule;
  const module = finish(passed, start);
  // What is left of a start that ran makes its objects, in a function of the backend's own.
  const started = optimizes && passed.startFuncIdx !== undefined && module.startFuncIdx !== passed.startFuncIdx;
  if (!services && !separate) return { module, started };
  // Both renumber functions, and read the numbers from GC instructions.
  const lowered = gcProgram(module);
  const finished = services ? withHostServices(lowered, hidesTime) : lowered;
  if (separate && regExpSlots) return { ...separateRegExp(finished, regExpSlots), started };
  return { module: finished, started };
}

/** A record type, and a function with a `try_table`: the newest parts of WebAssembly that programs use. */
// prettier-ignore
const MODERN_MODULE = new Uint8Array([
  0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
  1, 6, 2, 0x5f, 0, 0x60, 0, 0,
  3, 2, 1, 1,
  10, 8, 1, 6, 0, 0x1f, 0x40, 0, 0x0b, 0x0b,
]);

/** (#9024) A program that throws or traps does not start, and neither does any where the compiler has no WebAssembly. */
const startModule: StartModule = (module) => {
  if (typeof WebAssembly === "undefined") return undefined;
  const binary = emitBinary({ ...createEmptyModule(), ...module });
  try {
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
    return { exports, size: binary.length };
  } catch (error) {
    // Not the program's failure, but the compiler's, unless the host is an old one.
    if (error instanceof WebAssembly.CompileError && WebAssembly.validate(MODERN_MODULE)) throw error;
    return undefined;
  }
};
