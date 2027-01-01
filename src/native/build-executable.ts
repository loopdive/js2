// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Runs the machine's own clang on a translated module and the runtime beside it.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { NativeLibraryModule } from "../shared/contracts/library-link.js";
import { SHARED_BYTES } from "../shared/contracts/shared-bytes.js";
import {
  acrossUnits,
  type LlvmObjects,
  NativeBuildError,
  isClangDriver,
  madeFor,
  PROGRAM_SUFFIX,
  run,
  selectClang,
} from "./clang.js";

import {
  type NativeProfile,
  type Train,
  linkWithProfile,
  profileConflict,
  trainingStages,
  stableProfileNames,
} from "./execution-profile.js";
import { commandSources } from "./command-sources.js";
import { programFiles } from "./program-units.js";
import { compileRuntime } from "./compile-runtime.js";
import { type NativeObjectStore, llvmObjectStore } from "./llvm-objects.js";
import { type LinkedLibrary, linkedLibrary } from "./linked-library.js";
import { withMemoryImage } from "./memory-image.js";
import { type NativeEntries, moduleToLlvm, translateModule } from "./module-to-llvm.js";
import { DEEP_STACK_C, MAIN_C, RUNTIME_C, THREADED_RUNTIME_C } from "./runtime-c.js";
import { ATOMIC_WAIT_C, SHARED_BYTES_C, SHARED_BYTES_PREFIX } from "./shared-bytes-c.js";
import { sharedBytesModule } from "./shared-bytes-module.js";
import { threadWaitC } from "./thread-wait-c.js";
import { compileTasks, llvmTask, profileLinker, type ProfileObjects } from "./compile-tasks.js";
import { type DriverAnswer, machineFlags, nativeLevel, objectFlags, nativeToolchain } from "./clang.js";
import type { BodyTranslation } from "./command-bodies.js";
import type { NativeCallWeight } from "./trained-imports.js";
import { nativeObjects } from "./object-store.js";
import { WITHOUT_UNUSED } from "./shared-functions.js";
import { HAS_THREADS_C, nativeThreads } from "./threads-c.js";
import { TRAINING_END_C } from "./training-end-c.js";
import { WASI_RUNTIME_C } from "./wasi-c.js";
import { WASI_THREADS_C } from "./wasi-threads-c.js";
import { WEBGPU_RUNTIME_C } from "./webgpu-c.js";

const WINDOWS_LIBRARIES = ["-lbcrypt", "-lshell32"];
/** As much stack as Linux and macOS give, where Windows has 1 MB. */
const WINDOWS_STACK = 8 * 1024 * 1024;

/** What the linker needs behind the files on the system that clang names. No program keeps the names of functions. */
export function linkFlags(system: string): string[] {
  // The mathematics library is part of the C library on Windows and of the system on macOS.
  if (system.includes("windows-msvc")) return [...WINDOWS_LIBRARIES, `-Wl,/STACK:${WINDOWS_STACK}`];
  if (system.includes("windows")) return [...WINDOWS_LIBRARIES, `-Wl,--stack,${WINDOWS_STACK}`, "-static", "-s"];
  if (system.includes("apple")) return ["-lm"];
  // Only where the program calls it, 0.3 MB of memory otherwise.
  return ["-Wl,--as-needed", "-lm", "-s"];
}

export interface NativeResult {
  readonly compiler: string;
  readonly warnings?: string;
}

export interface NativeOptions {
  /** Native code defaults to clang -O3. Development builds skip the optimizer. */
  readonly optimize?: boolean;
  /** The CLI can keep the objects of the LLVM translation units. C headers and link inputs stay live. */
  readonly objects?: NativeObjectStore;
  /** Run an instrumented executable on representative inputs. Return raw LLVM profiles in the temporary folder. */
  readonly train?: Train;
  /** Collect counters at run time or use a previously merged profile. */
  readonly profile?: NativeProfile;
  /** Opt-in limit on LLVM body text for automatic training. Larger bodies compile once at -O0. */
  readonly maxTrainingBodyBytes?: number;
  /** Earlier LLVM call-graph weights. Only automatic training with a body budget can use these. */
  readonly callWeights?: readonly NativeCallWeight[];
  /** clang's name of the processor. Without it the program is made for the one it is built on. */
  readonly cpu?: string;
  readonly compiler?: string;
  /** The folder of a release of wgpu-native, with `include` and `lib`, for a program that uses WebGPU. */
  readonly webgpu?: string;
  readonly library?: NativeLibrary;
  /** (#10767) What a program lacks that `linksLibrary` allowed to. */
  readonly onLibrary?: NativeLibraryModule;
}

/** Functions that a program imports and this machine's code answers. */
export interface NativeLibrary {
  /** The module that they are imported from: `js2_<module>_<name>` is the function in C, which gets the memory first. */
  readonly module: string;
  /** Files and options for clang. */
  readonly link: readonly string[];
}

/** The part in C that starts the module, and the exports it calls. */
export interface ProgramMain {
  readonly text: string;
  readonly entries: NativeEntries;
}

/**
 * (#10733) As much LLVM text of a program with counters is one input of clang. An HTTP server of 26 MB took clang 14
 * minutes as a whole and one minute in parts, on 2026-12-31.
 */
const MOST_COUNTED_AS_WHOLE = 8 * 1024 * 1024;

const COMMAND: ProgramMain = { text: MAIN_C, entries: { names: ["_start"] } };

/** What clang needs to join the graphics library. The program looks for it beside itself, then where it was built. */
function webgpuFlags(folder: string, system: string): string[] {
  if (system.includes("windows"))
    throw new NativeBuildError("native programs with WebGPU can be built on Linux and macOS, not on Windows yet");
  const isApple = system.includes("apple");
  const library = `libwgpu_native.${isApple ? "dylib" : "so"}`;
  const [include, lib] = [resolve(folder, "include"), resolve(folder, "lib")];
  if (!existsSync(join(lib, library)) || !existsSync(include))
    throw new NativeBuildError(
      `${folder} does not hold include and lib/${library}: name the unpacked release of wgpu-native for this machine`,
    );
  const beside = isApple ? "@executable_path" : "$ORIGIN";
  return [`-I${include}`, `-L${lib}`, "-lwgpu_native", ...[beside, lib].map((path) => `-Wl,-rpath,${path}`)];
}

/** The module behind the shared buffers of a program, with functions that the program and C can call. */
const sharedBytesToLlvm = (system: string): string =>
  moduleToLlvm(sharedBytesModule(), { names: Object.keys(SHARED_BYTES), prefix: SHARED_BYTES_PREFIX }, system);

/** The files that make up the program for the system that clang names, by their names. */
export const nativeSources = (...args: Parameters<typeof programParts>): Record<string, string> =>
  programParts(...args).sources;

function programParts(
  binary: Uint8Array,
  system: string,
  main: ProgramMain = COMMAND,
  options: Pick<
    NativeOptions,
    "webgpu" | "library" | "train" | "profile" | "maxTrainingBodyBytes" | "callWeights"
  > = {},
  translate?: BodyTranslation,
  linked?: LinkedLibrary,
) {
  const { webgpu, library, train, profile, maxTrainingBodyBytes, callWeights } = options;
  const module = translateModule(binary, { ...main.entries, linked }, system, library?.module, translate);
  const counts = train !== undefined || profile !== undefined;
  // Training bypasses the object cache. Let the optimizer see callers and callees
  // together in both passes, unless that takes clang too long.
  const isSmall = module.functions.reduce((length, { body }) => length + body.length, 0) <= MOST_COUNTED_AS_WHOLE;
  const layout =
    (counts && isSmall) || system.includes("windows") || webgpu || library || main !== COMMAND || module.workers
      ? "whole"
      : "incremental";
  const modules = linked
    ? commandSources(module, linked.division(module))
    : programFiles(module, layout, maxTrainingBodyBytes, train ? callWeights : undefined);
  const uses = (symbol: string) => Object.values(modules).some((llvm) => llvm.includes(symbol));
  const threaded = !!module.workers;
  const forks = uses("@js2_ask_threads(");
  if (threaded && forks) throw new NativeBuildError("cannot fork process workers in a program with WASI threads");
  if (train && forks)
    throw new NativeBuildError("programs with workers cannot be trained: only the first process counts");
  const threads = forks ? nativeThreads(binary, system) : undefined;
  Object.assign(modules, threads?.modules);
  const shares = threads !== undefined || uses(`@${SHARED_BYTES_PREFIX}`);
  const direct = uses("declare i32 @js2_atomic_");
  const waits = shares || direct;
  if ((waits || threaded) && system.includes("windows"))
    throw new NativeBuildError(
      "native programs that share memory between threads can be built on Linux and macOS, not on Windows yet",
    );
  // A library declares it, and a program that asks for it is not linked with one.
  if (!linked && webgpu === undefined && uses("@js2_webgpu("))
    throw new NativeBuildError("the program uses WebGPU: name a release of wgpu-native with --native-webgpu");
  const sources: Record<string, string> = {
    ...modules,
    ...(module.workers === "guest" ? { "wasi-threads.c": WASI_THREADS_C } : {}),
    ...(shares ? { "shared-bytes.ll": sharedBytesToLlvm(system) } : {}),
    "runtime.c": [
      ...(threads ? [HAS_THREADS_C] : []),
      threaded ? THREADED_RUNTIME_C : RUNTIME_C,
      WASI_RUNTIME_C,
      ...(shares ? [SHARED_BYTES_C] : []),
      ...(direct ? [threadWaitC(shares)] : []),
      ...(waits ? [ATOMIC_WAIT_C] : []),
      ...(threads ? [threads.host] : []),
      ...(webgpu ? [WEBGPU_RUNTIME_C] : []),
      ...(counts ? [TRAINING_END_C] : []),
      ...(linked ? [DEEP_STACK_C] : []),
      main.text,
    ].join("\n"),
  };
  // Only commandSources emits code-N.ll. A separate data image, entry wrapper
  // or oversized program on its own does not make this a partitioned command.
  const splitProfile = profile?.kind === "use" && !forks && Object.hasOwn(modules, "code-1.ll");
  return { sources, threaded, splitProfile };
}

/**
 * Writes `binary`, which keeps its objects in linear memory, as a program for this machine. It is a WASI command unless
 * `main` starts it in another way.
 */
export function buildExecutable(
  binary: Uint8Array,
  output: string,
  options: NativeOptions = {},
  main = COMMAND,
): NativeResult {
  if (main !== COMMAND || !independent(binary, options)) return standardBuild(binary, output, options, main);
  const build = executable(binary, output, options, main);
  try {
    const plan = build.objects();
    if (plan) {
      for (const task of plan.pending) {
        run(build.compiler, task.args);
        task.save();
      }
    }
    return build.link(plan?.inputs(plan.runtime()));
  } finally {
    build.dispose();
  }
}

/** Build the independent LLVM parts beside the runtime. Never link or remove the folder while clang is writing. */
export async function buildCommand(
  binary: Uint8Array,
  output: string,
  options: NativeOptions,
  answer?: DriverAnswer,
): Promise<NativeResult> {
  // Reserve a processor for the runtime and the driver. On larger hosts
  // schedule up to two waves of three inputs together, independent of how
  // the command was partitioned or which of its objects were restored.
  const available = availableParallelism();
  const limit = Math.min(available - 1, 6, Math.max(3, Math.floor(available / 2)));
  if (!independent(binary, options)) {
    const build = prepare(binary, output, options, COMMAND);
    try {
      if (options.train || options.profile || !options.objects || options.library || !isClangDriver(build.compiler))
        return build.link(build.inputs());
      const runtime = build.runtime();
      let files: string[];
      try {
        files = build.inputs(true);
      } finally {
        await runtime;
      }
      return build.link(files);
    } finally {
      build.clean();
    }
  }
  if (!options.objects || limit < 1) return buildExecutable(binary, output, options);
  const build = executable(binary, output, options, COMMAND, answer);
  try {
    const plan = build.objects();
    if (!plan) return build.link();
    const [runtime, compiled] = await Promise.allSettled([
      Promise.resolve().then(plan.runtime),
      compileTasks(build.compiler, plan.pending, limit),
    ]);
    if (compiled.status === "rejected") throw compiled.reason;
    if (runtime.status === "rejected") throw runtime.reason;
    return build.link(plan.inputs(runtime.value));
  } finally {
    build.dispose();
  }
}

interface TrainingOptions extends Pick<NativeOptions, "cpu" | "compiler" | "callWeights"> {
  readonly train: (...run: Parameters<Train>) => ReturnType<Train> | Promise<ReturnType<Train>>;
  /** Opt into transient LLVM files. Observe each link input here instead of reading or changing sources in train. */
  readonly onImmutableInput?: (name: string, data: string | Uint8Array) => void | Promise<void>;
  /** 32 MB if it is left out. */
  readonly maxTrainingBodyBytes?: number;
  /** All processors but one if it is left out. */
  readonly jobs?: number;
  /** Optional plain executable beside the trained result, built from exactly the same inputs. */
  readonly control?: string;
  /** Keep instrumented LLVM objects across training runs. Never reuse their counters. */
  readonly trainingObjects?: NativeObjectStore;
  /** Plain control units have their own keys even when sharing the same store. */
  readonly controlObjects?: NativeObjectStore;
  /** Reuse a final LLVM unit only when the freshly merged profile also matches. */
  readonly profileObjects?: NativeObjectStore;
  /** Final profile-optimized LLVM objects in link order. Paths live until the callback settles. */
  readonly onProfileObjects?: ProfileObjects;
}

/** Compile independent units concurrently in each pass of automatic training. */
export async function buildTrainedExecutable(
  binary: Uint8Array,
  output: string,
  options: TrainingOptions,
  main: ProgramMain = COMMAND,
) {
  const { jobs = Math.max(1, availableParallelism() - 1), maxTrainingBodyBytes = 32 * 1024 * 1024 } = options;
  const { train, control, trainingObjects, controlObjects, profileObjects, onProfileObjects, onImmutableInput } =
    options;
  if (typeof train !== "function") throw new NativeBuildError("parallel training requires a training callback");
  if (!Number.isSafeInteger(jobs) || jobs < 1) throw new NativeBuildError("expected a positive clang job count");
  if (control !== undefined) {
    checkOutput(control);
    if (
      dirname(resolve(control)) !== dirname(resolve(output)) ||
      basename(control).normalize().toLowerCase() === basename(output).normalize().toLowerCase()
    )
      throw new NativeBuildError("choose a separate control file beside the trained executable");
  }
  // Only this function runs the callback, and waits for it.
  const build = prepare(binary, output, { ...options, maxTrainingBodyBytes, train: train as Train }, main);
  const { compiler, chosen, folder, unfinished, flags, linkFiles } = build;
  const plain = unfinished + ".plain";
  try {
    if (!isClangDriver(compiler)) throw new NativeBuildError("parallel training requires a plain clang driver");
    const limit = Math.min(jobs, availableParallelism());
    const inputs = onImmutableInput ? new Map<string, string>() : undefined;
    const files = build.inputs(false, inputs);
    if (onImmutableInput)
      for (const file of files) await onImmutableInput(basename(file), inputs?.get(file) ?? readFileSync(file));
    const link = profileLinker(chosen, flags, files, linkFiles, limit, inputs);
    const stage = trainingStages(chosen, folder);
    const names = trainingObjects || profileObjects ? stableProfileNames : [];
    await link(stage.program, stage.generate, { phase: "generate", names, objects: trainingObjects });
    const use = stage.collect(await train(stage.program, folder));
    let controlMs: number | undefined;
    if (control !== undefined) {
      const start = performance.now();
      await link(plain, ["-w"], { phase: "control", objects: controlObjects });
      controlMs = performance.now() - start;
    }
    // Who reads the objects needs machine code in them.
    const last = onProfileObjects ? use : [...use, ...acrossUnits(chosen, limit)];
    await link(unfinished, last, { phase: "profile-use", names, objects: profileObjects, capture: onProfileObjects });
    if (control !== undefined) renameSync(plain, control);
    renameSync(unfinished, output);
    return { compiler, controlMs };
  } finally {
    build.clean();
    rmSync(plain, { force: true });
  }
}

// WASI workers need separate C sources and thread flags. An incidental match just uses the full driver.
function independent(binary: Uint8Array, options: NativeOptions) {
  // What is linked with a library needs the library's objects, which only these builds have.
  if (options.onLibrary) return true;
  return (
    !options.train &&
    !options.profile &&
    options.maxTrainingBodyBytes === undefined &&
    options.optimize !== false &&
    !options.library &&
    !options.webgpu &&
    !Buffer.from(binary.buffer, binary.byteOffset, binary.length).includes("thread-spawn")
  );
}

function standardBuild(binary: Uint8Array, output: string, options: NativeOptions = {}, main: ProgramMain = COMMAND) {
  const build = prepare(binary, output, options, main);
  try {
    return build.link(build.inputs());
  } finally {
    build.clean();
  }
}

function checkOutput(output: string) {
  if (statSync(output, { throwIfNoEntry: false })?.isDirectory())
    throw new NativeBuildError(
      `the program cannot be written: ${output} is a directory. Choose another one with --out`,
    );
}

/** Both the command and training drivers must make the same target choices. */
function targetOptions({ cpu = "native", compiler = process.env.CC?.trim(), optimize = true }: NativeOptions) {
  return { cpu, wanted: compiler, optimize };
}

function prepare(program: Uint8Array, output: string, options: NativeOptions, main: ProgramMain) {
  const binary = withMemoryImage(program);
  const { cpu, wanted, optimize } = targetOptions(options);
  const { webgpu, library, objects, train, profile, maxTrainingBodyBytes: budget } = options;

  if (profile && train) throw new NativeBuildError("choose either automatic training or a manual profile");
  const conflict = profileConflict(profile, [output], optimize);
  if (conflict) throw new NativeBuildError(conflict);
  if (budget !== undefined && (!train || !optimize || !Number.isSafeInteger(budget) || budget <= 0))
    throw new NativeBuildError("a positive compiler budget requires automatic training and optimization");
  checkOutput(output);
  const chosen = selectClang(wanted);
  const { compiler } = chosen;
  const system = madeFor(compiler);
  const { sources: parts, threaded, splitProfile } = programParts(binary, system, main, options);
  const flags = [
    ...machineFlags(cpu, !train && profile?.kind !== "use"),
    optimize ? nativeLevel : "-O0",
    ...(threaded ? ["-pthread"] : []),
    ...(webgpu ? webgpuFlags(webgpu, system) : []),
  ];
  // Apple's driver ships with its linker. Let it import hot callees from
  // the other parts without compiling the entire command as one module.
  if (splitProfile && system.includes("apple") && isClangDriver(compiler) && chosen.version.startsWith("Apple clang"))
    flags.push("-flto=thin");
  const tool = { ...chosen, flags: [...flags, "-c"] };
  const folder = mkdtempSync(join(tmpdir(), "js2-native-"));
  // Beside the result, so that it appears there finished or not at all.
  const unfinished = join(dirname(output), "." + basename(folder));
  const runtime = join(folder, "runtime.c");
  function linkFiles(files: string[], path: string, extra: string[], log?: string) {
    const args = [...flags, ...extra, ...files, ...(library?.link ?? []), "-o", path, ...linkFlags(system)];
    return log ? run(compiler, args, log) : run(compiler, args);
  }
  return {
    compiler,
    chosen,
    flags,
    folder,
    linkFiles,
    unfinished,
    runtime: () => compileRuntime(tool, runtime, parts["runtime.c"]),
    inputs(parallel = false, deferred?: Map<string, string>) {
      const cache = !train && !profile && objects ? llvmObjectStore(objects, tool) : undefined;
      return Object.entries(parts).map(([name, text]) => {
        const source = join(folder, name);
        if (parallel && source === runtime) return runtime + ".o";
        if (budget !== undefined && name.startsWith("quick-")) {
          // Link the identical object into the instrumented and the final program.
          writeFileSync(source, text);
          const object = source + ".o";
          run(compiler, [...flags, "-O0", "-c", source, "-o", object]);
          if (deferred) unlinkSync(source);
          return object;
        }
        return nativeInput(source, text, cache, deferred);
      });
    },
    link(files: string[]) {
      const warnings = linkWithProfile(chosen, folder, unfinished, train, profile, (path, extra, log) =>
        linkFiles(files, path, extra, log),
      );
      renameSync(unfinished, output);
      return warnings ? { compiler, warnings } : { compiler };
    },
    clean() {
      rmSync(folder, { recursive: true, force: true });
      rmSync(unfinished, { force: true });
    },
  };
}

/** The runtime depends on system headers. Only LLVM files are self-contained. */
function nativeInput(source: string, text: string, cache?: LlvmObjects, deferred?: Map<string, string>): string {
  const llvm = source.endsWith(".ll");
  if (!cache || !llvm) {
    if (llvm && deferred) deferred.set(source, text);
    else writeFileSync(source, text);
    return source;
  }
  const task = llvmTask(cache, source, basename(source), text);
  if (task) {
    writeFileSync(source, text);
    run(cache.tool.compiler, task.args);
    task.save();
  }
  return source + ".o";
}
function executable(
  program: Uint8Array,
  output: string,
  options: NativeOptions,
  main: ProgramMain,
  answer?: DriverAnswer,
) {
  const { cpu, wanted, optimize } = targetOptions(options);
  const { webgpu, library, onLibrary, objects } = options;
  const binary = withMemoryImage(program);
  checkOutput(output);
  const { compiler, system, invocation } = nativeToolchain(
    wanted,
    cpu,
    !!objects && main === COMMAND && !webgpu && !library,
    answer,
  );
  const linked =
    onLibrary &&
    linkedLibrary(
      onLibrary,
      system,
      (module, linked) => translateModule(module, { ...main.entries, linked }, system),
      optimize,
      objects,
    );
  const sources = (translate?: BodyTranslation) =>
    nativeSources(binary, system, main, { webgpu, library }, translate, linked);
  const level = optimize ? nativeLevel : "-O0";
  // Beside the result, so that it appears there finished or not at all.
  // The macOS linker signs the file under its temporary name. Keep the process id out of the signature.
  const folder = mkdtempSync(join(dirname(resolve(output)), ".js2-native-"));
  const unfinished = join(folder, "program");
  const libraryFolder = join(folder, "library");
  if (linked) mkdirSync(libraryFolder);
  // The linker leaves out what the program does not reach.
  const sections = linked ? ["-ffunction-sections"] : [];
  return {
    compiler,
    objects() {
      if (!objects || !invocation) return undefined;
      const flags = [...objectFlags(cpu, level), ...sections];
      const compilation = { compiler, system, invocation, flags, store: objects };
      const own = nativeObjects({ ...compilation, folder, output, library: linked?.module }, binary, sources);
      if (!linked) return own;
      const other = nativeObjects({ ...compilation, folder: libraryFolder }, linked.module, linked.sources);
      return {
        pending: [...own.pending, ...other.pending],
        runtime: own.runtime,
        inputs: (runtime: string) => [...own.inputs(runtime), ...other.inputs()],
      };
    },
    link(compiled?: string[]) {
      const flags = [
        level,
        ...(webgpu ? webgpuFlags(webgpu, system) : []),
        ...sections,
        ...(linked ? [WITHOUT_UNUSED] : []),
      ];
      const written = (texts: Record<string, string>, into: string) =>
        Object.entries(texts).map(([name, text]) => nativeInput(join(into, name), text));
      const inputs = compiled ?? [...written(sources(), folder), ...written(linked?.sources() ?? {}, libraryFolder)];
      inputs.push(...(library?.link ?? []));
      runClang(compiler, [...flags, ...inputs, "-o", unfinished, ...linkFlags(system)], cpu);
      renameSync(unfinished, output);
      return { compiler };
    },
    dispose: () => rmSync(folder, { recursive: true, force: true }),
  };
}

/** Runs `compiler` for the processor `cpu` with the flags that give the numbers of JavaScript. */
export function runClang(compiler: string, args: readonly string[], cpu = "native"): void {
  run(compiler, [...machineFlags(cpu), ...args]);
}
