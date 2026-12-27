// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8446) A sealed Prepared program holds neutral operations. This is the one place that turns it into the form of its
// backend, which decides how objects are stored.
import type { CompileOptions } from "../index.js";
import { type StartedModule, type StartModule, withEmptiedArray } from "../wasm/physical/started-module.js";
import { KEPT_INDEX_TEXTS } from "../runtime/wasmgc/values/string-index-key-body.js";
import { lowerToLinearMemory } from "../backend/linear/module-lowering.js";
import { trappingOnServices, withHostServices } from "../runtime/platform/embedder/host-services.js";
import { askedPosition, contractPosition } from "../runtime/platform/host-functions.js";
import { connectSharedBytes, usesSharedBytes } from "../runtime/platform/shared-bytes/connect-program.js";
import { withTextMemory } from "../runtime/platform/text-memory.js";
import { hostAreaEnd, toWasiCommand } from "../runtime/platform/wasi/command-module.js";
import { UNITS_ADDRESS } from "../shared/contracts/text-copy-abi.js";
import { PAGE_EXCHANGE } from "../shared/contracts/page-abi.js";
import { finalizeInternalGcProgram, finalizeWithoutPasses } from "../backend/wasmgc/program/internal-gc-carriers.js";
import { type ColdRegionProfile, outlineColdRegions } from "../backend/wasmgc/program/outline-cold-regions.js";
import { orderProfiledFields } from "../backend/wasmgc/program/profiled-field-order.js";
import { artifactHash } from "./artifact-hash.js";
import { evaluateStartup } from "../backend/wasmgc/startup/evaluated-startup.js";
import { withStoredTexts } from "../backend/wasmgc/texts/stored-texts.js";
import { emitBinary } from "../emit/binary.js";
import { type FinishedModule, unpacked } from "../emit/finished-module.js";
import { createEmptyModule, type WasmModule } from "../ir/types.js";
import { buildLimits } from "../shared/contracts/build-preference.js";
import type { LibraryModule } from "../shared/contracts/library-link.js";
import type { CompileTargetProfile } from "../target-profile.js";
import { emittedFunctionBodies } from "../wasm/code-immediates.js";
import { countStackDepth } from "../wasm/physical/count-stack-depth.js";
import { neutralProgram } from "../wasm/physical/neutral-program.js";
import { gcProgram } from "../wasm/physical/neutral-to-gc.js";
import {
  type Packed,
  PackedCode,
  packInto,
  packModule,
  type PackedStorage,
  unpackModule,
} from "../wasm/physical/packed-code.js";
import { toGcModule } from "../wasm/physical/packed-gc-form.js";
import { physicalFunctionIndex } from "../wasm/physical/validate-module.js";
import { shareLocals } from "../wasm/physical/shared-locals.js";
import type { NeutralProgram } from "./library-bodies.js";
import { type CompiledLibrary, emitOnLibrary, hostFor, libraryPart, putOnLibrary } from "./program-library.js";
import { emitBesideLibrary } from "./shared-library.js";
import { separateRegExp } from "./regexp-link.js";
import type { PreparedProfileOptions } from "./ir-program-presentation.js";

/** The hashes of the bodies a profile names, by function index. */
function profiledBodies(profile: ColdRegionProfile, raw: FinishedModule): Map<number, string> {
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

/** Linear memory takes the library's bodies, not its module, so the program is a whole one. */
function onBodies(program: NeutralProgram, { bodies }: CompiledLibrary): NeutralProgram {
  if (!bodies) throw new Error("the compiled library is for WasmGC only");
  return bodies.putInto(program);
}

/** The passes over the closed program. `finish` answers the module that a profile names its places in. */
function optimizeProgram(
  program: NeutralProgram,
  backend: CompileTargetProfile["backend"],
  options: PreparedProfileOptions,
  keepsPositions: boolean,
  finish: (passed: Packed<NeutralProgram>) => FinishedModule,
): Packed<NeutralProgram> {
  const { propertyReadProfiling: request, coldRegionProfile, fieldOrderProfile } = options;
  let passed = finalizeInternalGcProgram(
    program,
    keepsPositions,
    request && { request, fingerprint: (baseline) => artifactHash(emitBinary(finish(baseline))) },
    options.experimentalCompactRecordParentCache !== false,
  );
  // These two still take the program as objects.
  const pack = (neutral: NeutralProgram) => packModule(neutral, keepsPositions, "neutral");
  // A cold arm is named by its place among the emitted `if`s, which only the WasmGC form shares with the program.
  if (backend === "wasmgc" && coldRegionProfile?.schema === "wasmgc-cold-if-v1" && !passed.imports.length) {
    // Before `finish`, which changes the code that it gets.
    const neutral = unpackModule<NeutralProgram>(passed);
    passed = pack(outlineColdRegions(neutral, coldRegionProfile, profiledBodies(coldRegionProfile, finish(passed))));
  }
  if (
    fieldOrderProfile &&
    !passed.imports.length &&
    request?.mode !== "instrument" &&
    options.truthinessProfiling?.mode !== "map"
  )
    passed = pack(orderProfiledFields(unpackModule<NeutralProgram>(passed), fieldOrderProfile));
  return passed;
}

/** `started`: whether the program's top-level code ran to its end just now, so that the module begins behind it. */
export interface LoweredPreparedProgram {
  readonly module: FinishedModule;
  readonly started: boolean;
  /** Of a program on a library: the whole module, which `module` alone is not, or the program and the library beside it. */
  readonly emitOnLibrary?: () => { readonly binary: Uint8Array; readonly libraryModule?: LibraryModule };
  readonly regExpModule?: Uint8Array;
}

export function lowerPreparedProgram(
  mod: WasmModule,
  { backend, environment }: CompileTargetProfile,
  options: PreparedProfileOptions & Pick<CompileOptions, "prefer" | "sourceMap" | "libraryLink">,
  library?: CompiledLibrary,
  regExpSlots?: readonly number[],
): LoweredPreparedProgram {
  const emitted = neutralProgram(mod);
  const program = backend === "linear" ? withCopyingConcat(library ? onBodies(emitted, library) : emitted) : emitted;
  const command = environment === "wasi";
  if (backend === "linear" && library && (command || options.hostServices))
    throw new Error("a program on a compiled library for linear memory cannot ask its host");
  const separate = options.regExpLink === "separate";
  if (separate && (command || library || !regExpSlots))
    throw new Error("Separate RegExp needs a standalone Prepared program.");
  const nestedCalls = !command && askedPosition(program, PAGE_EXCHANGE) !== undefined;
  const keepsPositions = options.sourceMap === true;
  const lowerToLinear = (neutral: NeutralProgram, start?: StartModule): FinishedModule => {
    const reserved = command ? hostAreaEnd(neutral) : undefined;
    const lowered = lowerToLinearMemory(neutral, {
      ...{ start, keepsPositions, reserved, nestedCalls },
      library: library && libraryPart(library),
    });
    const module =
      contractPosition(lowered, UNITS_ADDRESS) === undefined ? lowered : withTextMemory(gcProgram(unpacked(lowered)));
    const kept = library?.bodies?.kept;
    return kept ? packInto(kept.code(keepsPositions), unpacked(module)) : module;
  };
  const lowerToGc = (neutral: Packed<NeutralProgram>, start?: StartModule): FinishedModule => {
    const code = toGcModule(neutral);
    if (library) return code;
    const lowered = start ? evaluateStartup(code, start) : code;
    // Another module that is joined with this one has data of its own, or none.
    return separate ? lowered : withStoredTexts(lowered, lowered !== code);
  };
  // (#10080) The passes know functions by the shape of their code, and a frame is as large as its locals.
  const overflow = library ? undefined : program.stackOverflow;
  const counted = (ready: NeutralProgram): NeutralProgram =>
    overflow === undefined ? ready : countStackDepth(ready, overflow);
  // (#9477) A program that runs once gains back neither the passes nor a start ahead of time.
  const { optimizes } = buildLimits(options.prefer);
  // (#8757) Behind every pass: one may add locals, or ask whether a local is written once. The profiles name this form.
  const finish = (passed: Packed<NeutralProgram>, start?: StartModule): FinishedModule => {
    const whole = start ? withEmptiedArray(passed, KEPT_INDEX_TEXTS) : passed;
    const shared = optimizes ? shareLocals(whole) : whole;
    if (backend === "linear") return lowerToLinear(counted(unpackModule(shared)), start);
    return lowerToGc(
      overflow !== undefined ? packModule(counted(unpackModule(shared)), keepsPositions, "neutral") : shared,
      start,
    );
  };
  const emptyCode = () => new PackedCode(keepsPositions, "neutral");
  // The passes are for a closed module, and a library (#8635) is finished already.
  if (library) {
    const code = backend === "linear" ? library.bodies?.code(keepsPositions) : undefined;
    const module = finish(finalizeWithoutPasses(program, code ?? emptyCode()));
    // Here the library is lowered too, but its passes and an early start would be made again for each program.
    if (backend === "linear") return { module, started: false };
    const lowered = gcProgram(unpacked(module));
    const host = hostFor(environment, options);
    if (options.libraryLink === "dynamic") {
      // The library serves programs that reach other functions, too.
      const beside = putOnLibrary(lowered, { ...library, onlyReached: false }, host);
      return { module: beside.module, started: false, emitOnLibrary: () => emitBesideLibrary(beside) };
    }
    const placed = putOnLibrary(lowered, library, host);
    return { module: placed.module, started: false, emitOnLibrary: () => ({ binary: emitOnLibrary(placed) }) };
  }
  // What a caller asked to be told about property reads comes from those passes too.
  const passes = optimizes || options.propertyReadProfiling !== undefined;
  const passed = passes
    ? optimizeProgram(program, backend, options, keepsPositions, finish)
    : finalizeWithoutPasses(program, emptyCode());
  const hidesTime = options.hideTime === true;
  // What a command does on starting is for its host to see, so it does not start now.
  if (command) {
    const own = toWasiCommand(gcProgram(unpacked(finish(passed))), { hidesTime, isThread: options.isThread === true });
    return { module: connectSharedBytes(own), started: false };
  }
  const services = options.hostServices;
  const start: StartModule = services ? (program) => startModule(trappingOnServices(program)) : startModule;
  const module = finish(passed, optimizes ? start : undefined);
  // What is left of a start that ran makes its objects, in a function of the backend's own.
  const started = passed.startFuncIdx !== undefined && module.startFuncIdx !== passed.startFuncIdx;
  if (!services && !separate && !usesSharedBytes(module)) return { module, started };
  // All three renumber functions, and read the numbers from GC instructions.
  const lowered = gcProgram(unpacked(module));
  const finished = connectSharedBytes(services ? withHostServices(lowered, hidesTime) : lowered);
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
const startModule = (module: PackedStorage): StartedModule | undefined => {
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
