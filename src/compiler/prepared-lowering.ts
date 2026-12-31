// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8446) A sealed Prepared program holds neutral operations. This is the one place that turns it into the form of its
// backend, which decides how objects are stored.
import type { CompileOptions } from "../index.js";
import { readFileSync, writeFileSync } from "node:fs";
import { KeptLibrary, movedCode, type StoredLibrary } from "../backend/linear/kept-library.js";
import { codeWithFacts } from "../backend/linear/stored-facts.js";
import { readOddNumbers, withOddNumbers } from "./library-bodies.js";
import { physicalFunctionIndex } from "../wasm/physical/validate-module.js";
import {
  type ModuleStart,
  type StartedModule,
  USUAL_START,
  WHOLE_START,
  withEmptiedArray,
} from "../wasm/physical/started-module.js";
import { KEPT_INDEX_TEXTS } from "../runtime/wasmgc/values/string-index-key-body.js";
import { lowerToLinearMemory } from "../backend/linear/module-lowering.js";
import { trappingOnServices, withHostServices, withLibraryHosts } from "../runtime/platform/embedder/host-services.js";
import { askedPosition, contractPosition } from "../runtime/platform/host-functions.js";
import { connectSharedBytes, usesSharedBytes } from "../runtime/platform/shared-bytes/connect-program.js";
import { withTextMemory } from "../runtime/platform/text-memory.js";
import {
  type CommandOptions,
  hostAreaEnd,
  keptByCommand,
  toWasiCommand,
} from "../runtime/platform/wasi/command-module.js";
import { ENGINE } from "../shared/contracts/engine-abi.js";
import { UNITS_ADDRESS } from "../shared/contracts/text-copy-abi.js";
import { COMPONENT_INVOKE } from "../shared/contracts/value-bridge-abi.js";
import { DOM_BUFFER } from "../shared/contracts/direct-dom.js";
import { PAGE_EXCHANGE } from "../shared/contracts/page-abi.js";
import { lowerCommand } from "./command-passes.js";
import { finalizeInternalGcProgram, finalizeWithoutPasses } from "../backend/wasmgc/program/internal-gc-carriers.js";
import { type ColdRegionProfile, outlineColdRegions } from "../backend/wasmgc/program/outline-cold-regions.js";
import { orderProfiledFields } from "../backend/wasmgc/program/profiled-field-order.js";
import { artifactHash } from "./artifact-hash.js";
import { startupProjection } from "../backend/wasmgc/startup/own-data-rows.js";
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
import { compactReferenceFrames } from "../wasm/physical/large-reference-frames.js";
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
import { withCopyingConcat } from "./linear-concat.js";
import { shareArms } from "../wasm/physical/shared-arms.js";
import { shareLocals } from "../wasm/physical/shared-locals.js";
import { simplifyCommandFunctions } from "./command-functions.js";
import type { NeutralProgram } from "./library-bodies.js";
import { emitPart } from "./linked-parts.js";
import { startingWithParts, startParts, withoutParts, withStartInParts } from "./start-in-parts.js";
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
  withValuesFromStart,
} from "./program-library.js";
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

/** Without its name it does not count as one that asks the host. */
const DROPPED: Pick<NeutralProgram["functions"][number], "name" | "locals" | "body"> = {
  name: "",
  locals: [],
  body: [{ op: "unreachable" }],
};

const invocationContextHandles = (p: NeutralProgram) =>
  new Set(p.invocationContext?.adapters.map((h) => physicalFunctionIndex(p, h)));
/** Linear memory takes the library's bodies, not its module, so the program is a whole one, with the parts before it. */
function onBodies(program: NeutralProgram, library: CompiledLibrary) {
  const { bodies, prefix, part, links, onlyReached } = library;
  if (!bodies) throw new Error("the compiled library is for WasmGC only");
  const end = libraryEnd(prefix);
  const own = bodies.putInto(program, end.global);
  const whole = part?.earlier?.length ? joinNeutralParts(own, part.earlier, end) : own;
  const reached = reachedFunctions(whole, links, !onlyReached);
  // What nothing calls costs no time and asks no host.
  const all = process.env.ALL || process.env.MAKE || process.env.USE;
  if (process.env.USE) {
    const slots = invocationContextHandles(program);
    const functions = whole.functions.map((fn, index) =>
      index >= end.function || slots.has(index) ? fn : { ...fn, locals: [], body: [{ op: "unreachable" } as const] },
    );
    return { bodies, whole: withValuesFromStart({ ...whole, functions }, library) };
  }
  const functions = whole.functions.map((fn, index) =>
    index >= end.function || (all ? fn.body.length > 0 : reached.has(index)) ? fn : { ...fn, ...DROPPED },
  );
  return { bodies, whole: withValuesFromStart({ ...whole, functions }, library) };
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

type LoweringOptions = PreparedProfileOptions & Pick<CompileOptions, "prefer" | "sourceMap" | "libraryLink">;

/** Whether what the program calls may call it in turn, before it answers. */
const hasNestedCalls = (program: NeutralProgram): boolean =>
  [PAGE_EXCHANGE, ENGINE, COMPONENT_INVOKE].some((contract) => askedPosition(program, contract) !== undefined);

interface LinearLowering {
  readonly start?: ModuleStart;
  readonly keepsPositions: boolean;
  readonly reserved?: number;
  readonly nestedCalls: boolean;
  readonly library?: CompiledLibrary;
}

function lowerToLinear(neutral: NeutralProgram, { library, ...settings }: LinearLowering): FinishedModule {
  const lowered = lowerToLinearMemory(neutral, {
    ...settings,
    projection: settings.start && !library ? startupProjection(neutral) : undefined,
    library: library && libraryPart(library),
  });
  const module =
    contractPosition(lowered, UNITS_ADDRESS) === undefined ? lowered : withTextMemory(gcProgram(unpacked(lowered)));
  const kept = library?.bodies?.kept;
  return kept && !kept.isStored ? packInto(kept.code(settings.keepsPositions), unpacked(module)) : module;
}

/** The finished `module` as a WASI command. */
const commandOf = (module: WasmModule, options?: CommandOptions): WasmModule =>
  connectSharedBytes(toWasiCommand(module, options));

/** The library has had its passes, and a start ahead of time would be made again for each program. */
function lowerOnBodies(
  program: NeutralProgram,
  library: CompiledLibrary,
  { prefer, hostServices, sourceMap }: LoweringOptions,
  isCommand: boolean,
): LoweredPreparedProgram {
  if (library.part?.isLast === false) return keptPart(program, library);
  const nestedCalls = hasNestedCalls(program);
  const keepsPositions = sourceMap === true;
  const { bodies, whole } = onBodies(program, library);
  const passed = finalizeWithoutPasses(withCopyingConcat(whole), bodies.code(keepsPositions), !!process.env.USE);
  let neutral = unpackModule<NeutralProgram>(buildLimits(prefer).optimizes ? shareLocals(passed) : passed);
  const N = libraryEnd(library.prefix).function;
  let use = library;
  if (process.env.USE) {
    const g = globalThis as { __st?: StoredLibrary };
    const stored = (g.__st ??= JSON.parse(readFileSync(process.env.USE, "utf8"), readOddNumbers) as StoredLibrary);
    const total = neutral.functions.length + stored.functions.length - N;
    const added = stored.functions.length - N;
    const at = (place: number) => (place < N ? place : total - added + place - N);
    const made = stored.functions.map(({ facts, body, ...fn }) => ({
      ...fn,
      body: body ? movedCode(body, (kind, i) => (kind === "function" ? at(i) : i)) : codeWithFacts(facts!, at),
    }));
    neutral = { ...neutral, functions: [...made.slice(0, N), ...neutral.functions.slice(N), ...made.slice(N)] };
    use = { ...library, bodies: { kept: KeptLibrary.of(stored) } as unknown as typeof library.bodies };
  }
  const t0 = performance.now();
  const reserved = isCommand ? hostAreaEnd(neutral) : undefined;
  const module = lowerToLinear(neutral, { keepsPositions, reserved, nestedCalls, library: use });
  if (process.env.MAKE) {
    const adapters = new Set(neutral.invocationContext?.adapters.map((h) => physicalFunctionIndex(neutral, h)));
    const st = library.bodies!.kept.store(
      (p) => adapters.has(p),
      (h) => physicalFunctionIndex(neutral, h),
    );
    writeFileSync(process.env.MAKE, JSON.stringify(st, withOddNumbers));
    console.log("made", st.functions.length, N, "askers", st.added.filter((x) => !x).length, "adapters", adapters.size);
    process.env.MAKE = "";
  }
  if (process.env.LOGK) console.log("linear", Math.round(performance.now() - t0));
  if (isCommand) return { module: commandOf(gcProgram(unpacked(module))), started: false };
  if (!hostServices) return { module, started: false };
  const hosted = withLibraryHosts(gcProgram(unpacked(module)), askedSlots(library), hostServices === "random");
  return { module: hosted, started: false };
}

/** The program on a library that is finished already: the passes are for a closed module. */
function lowerOnModule(
  program: NeutralProgram,
  library: CompiledLibrary,
  host: LibraryHost,
  { prefer, libraryLink, sourceMap }: LoweringOptions,
): LoweredPreparedProgram {
  const passed = finalizeWithoutPasses(program, new PackedCode(sourceMap === true, "neutral"));
  const module = gcProgram(unpackModule(toGcModule(buildLimits(prefer).optimizes ? shareLocals(passed) : passed)));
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

/** A read profile names the emitted module. A cold region names a branch that startup can remove. */
type FinishProgram = (passed: Packed<NeutralProgram>, stage?: "before-start") => FinishedModule;

/** Only the command wrapper may see the exception payload. Keep the actual
 * exports until the wrapper consumes them, including during profiling. */
function commandRecords(program: NeutralProgram) {
  if (
    !program.javaScriptExports ||
    program.exports.some(keptByCommand) ||
    usesSharedBytes(program) ||
    hasNestedCalls(program)
  )
    return program;
  return { ...program, privateRecordReaders: program.javaScriptExports };
}

/** The passes over the closed program. */
function optimizeProgram(
  program: NeutralProgram,
  backend: CompileTargetProfile["backend"],
  options: PreparedProfileOptions,
  keepsPositions: boolean,
  finish: FinishProgram,
): Packed<NeutralProgram> {
  const { propertyReadProfiling: request, coldRegionProfile, fieldOrderProfile } = options;
  const order =
    fieldOrderProfile?.schema === "wasmgc-field-order-v1" &&
    Array.isArray(fieldOrderProfile.layouts) &&
    request?.mode !== "instrument" &&
    options.truthinessProfiling?.mode !== "map"
      ? fieldOrderProfile
      : undefined;
  let passed = finalizeInternalGcProgram(
    program,
    keepsPositions,
    request && { request, fingerprint: (baseline) => artifactHash(emitBinary(finish(baseline))) },
    {
      compactRecordParentCache: options.experimentalCompactRecordParentCache !== false,
      backend,
      wideFields: order?.wideFields,
    },
  );
  // These two still take the program as objects.
  const pack = (neutral: NeutralProgram) => packModule(neutral, keepsPositions, "neutral");
  // A cold arm is named by its place among the emitted `if`s, which only the WasmGC form shares with the program.
  if (backend === "wasmgc" && coldRegionProfile?.schema === "wasmgc-cold-if-v1" && !passed.imports.length) {
    // Before `finish`, which changes the code that it gets.
    // The profile counts the `if`s of a module whose equal arms are shared already.
    const shared = shareArms(passed);
    const neutral = unpackModule<NeutralProgram>(shared);
    const raw = finish(shared, "before-start");
    passed = pack(outlineColdRegions(neutral, coldRegionProfile, profiledBodies(coldRegionProfile, raw)));
  }
  if (order?.layouts.length && !passed.imports.length)
    passed = pack(orderProfiledFields(unpackModule<NeutralProgram>(passed), order));
  return passed;
}

/** `started`: whether the program's top-level code, or a command's first modules, ran just now: the module goes on from there. */
export interface LoweredPreparedProgram {
  readonly module: FinishedModule;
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
    const behind = library.part?.isFirst === false ? withoutLibraryStart(emitted, library) : emitted;
    return backend === "linear"
      ? lowerOnBodies(behind, library, options, command)
      : lowerOnModule(behind, library, hostFor(environment, options), options);
  }
  // (#10749) Only a command that asks for it, as its start costs a compile more time and its code some facts.
  const startsAhead =
    command && backend === "linear" && !!options.evaluateStart && !options.isThread && !usesSharedBytes(emitted);
  const whole = startsAhead ? withStartInParts(emitted) : emitted;
  const program = backend === "linear" ? withCopyingConcat(whole) : whole;
  const nestedCalls = !command && hasNestedCalls(program);
  const keepsPositions = options.sourceMap === true;
  const lowerToGc = (neutral: Packed<NeutralProgram>, start?: ModuleStart): FinishedModule => {
    const code = toGcModule(neutral);
    // Another module that is joined with this one has data of its own, or none.
    const lowered = start ? evaluateStartup(code, start, separate ? undefined : withStoredTexts) : code;
    return separate || lowered !== code ? lowered : withStoredTexts(code, false);
  };
  // (#10080) The passes know functions by the shape of their code, and a frame is as large as its locals.
  const overflow = program.stackOverflow;
  const counted = (ready: NeutralProgram): NeutralProgram =>
    overflow === undefined ? ready : countStackDepth(ready, overflow);
  // (#9477) A program that runs once gains back neither the passes nor a start ahead of time.
  const { optimizes } = buildLimits(options.prefer);
  const services = options.hostServices;
  const startup: ModuleStart = {
    ...(options.evaluateStart ? WHOLE_START : USUAL_START),
    ...(startsAhead
      ? { entered: startingWithParts, run: (module) => startParts(module, instantiator) }
      : { run: (module) => startModule(services ? trappingOnServices(module) : module) }),
  };
  // (#8757) Behind every pass: one may add locals, or ask whether a local is written once. The profiles name this form.
  const simple =
    command &&
    optimizes &&
    !keepsPositions &&
    !options.truthinessProfiling &&
    !options.propertyReadProfiling &&
    !options.callTargetProfiling &&
    !options.wasmBranchProfile &&
    !options.fieldOrderProfile &&
    !options.coldRegionProfile;

  type Pass = (input: NeutralProgram) => Packed<NeutralProgram>;
  // A map for truthiness names the functions whose branches it counts, so their code stays in them.
  const shareCode = (module: Packed<NeutralProgram>) =>
    shareLocals(options.truthinessProfiling?.mode === "map" ? module : shareArms(module));
  const finish = (pass: Pass, stage?: "before-start"): FinishedModule => {
    const start = optimizes && (!command || startsAhead) && stage !== "before-start" ? startup : undefined;
    const share = (input: NeutralProgram) => {
      const passed = pass(input);
      const whole = start ? withEmptiedArray(passed, KEPT_INDEX_TEXTS) : passed;
      return optimizes ? shareCode(whole) : whole;
    };
    if (backend === "linear") {
      const ready = (input: NeutralProgram) => counted(unpackModule(share(input)));
      const lower = (neutral: NeutralProgram) => {
        const buffered = options.directPage?.dynamic?.buffered;
        if (buffered && (neutral.memories.length || usesSharedBytes(neutral)))
          throw new Error("DOM buffer requires private memory");
        const reserved = command ? hostAreaEnd(neutral) : buffered ? DOM_BUFFER.end : undefined;
        return lowerToLinear(neutral, { start, keepsPositions, reserved, nestedCalls });
      };
      if (!simple) return lower(ready(program));
      // The answers of the store are for other texts in the same program, which a start could have read.
      if (startsAhead) return lower(simplifyCommandFunctions(ready(program)));
      return lowerCommand(
        program,
        options.experimentalCompactRecordParentCache !== false,
        (input) => simplifyCommandFunctions(ready(input)),
        (neutral) => unpacked(lower(neutral)),
      );
    }
    const shared = share(program);
    // Closed WASI commands can have the same oversized startup frames as a standalone module.
    const framed = command || environment === "none" ? compactReferenceFrames(shared, command && !optimizes) : shared;
    return lowerToGc(
      overflow !== undefined ? packModule(counted(unpackModule(framed)), keepsPositions, "neutral") : framed,
      start,
    );
  };
  // What a caller asked to be told about property reads comes from those passes too.
  const passes = optimizes || options.propertyReadProfiling !== undefined;
  const run: Pass = (input) =>
    passes
      ? optimizeProgram(
          command && !options.isThread ? commandRecords(input) : input,
          backend,
          options,
          keepsPositions,
          (baseline, stage) => finish(() => baseline, stage),
        )
      : finalizeWithoutPasses(input, new PackedCode(keepsPositions, "neutral"));
  const hidesTime = options.hideTime === true;
  if (command) {
    const { module, started } = withoutParts(gcProgram(unpacked(finish(run))));
    return { module: commandOf(module, { hidesTime, isThread: options.isThread === true }), started };
  }
  const passed = run(program);
  const module = finish(() => passed);
  // What is left of a start that ran makes its objects, in a function of the backend's own.
  const started = passed.startFuncIdx !== undefined && module.startFuncIdx !== passed.startFuncIdx;
  if (!services && !separate && !usesSharedBytes(module)) return { module, started };
  // All three renumber functions, and read the numbers from GC instructions.
  const lowered = gcProgram(unpacked(module));
  const finished = connectSharedBytes(
    services ? withHostServices(lowered, hidesTime, services === "random", options) : lowered,
  );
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

/** Makes instances of `module`, or nothing where the compiler has no WebAssembly. */
const instantiator = (module: PackedStorage): (() => StartedModule) | undefined => {
  if (typeof WebAssembly === "undefined") return undefined;
  const binary = emitBinary({ ...createEmptyModule(), ...module });
  try {
    const compiled = new WebAssembly.Module(binary as BufferSource);
    return () => ({ exports: new WebAssembly.Instance(compiled).exports, size: binary.length });
  } catch (error) {
    // Not the program's failure, but the compiler's, unless the host is an old one.
    if (error instanceof WebAssembly.CompileError && WebAssembly.validate(MODERN_MODULE)) throw error;
    return undefined;
  }
};

/** (#9024) A program that throws or traps does not start. */
const startModule = (module: PackedStorage): StartedModule | undefined => {
  const instance = instantiator(module);
  try {
    return instance?.();
  } catch {
    return undefined;
  }
};
