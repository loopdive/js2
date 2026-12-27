#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import * as nodeModule from "node:module";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { enableCliCompileCache } from "./cli-compile-cache.js";
import { openFunctionStore } from "./cli-function-store.js";
import { openLibraryStore } from "./cli-library-store.js";
import { defaultCacheDir } from "./env.js";
import type { PerformanceReport } from "./ir/text/performance-report.js";
import { isLibraryLink, LIBRARY_LINKS, type LibraryLink } from "./shared/contracts/library-link.js";
import { BUILD_PREFERENCES, type BuildPreference, isBuildPreference } from "./shared/contracts/build-preference.js";

// #6478 — must run BEFORE the dynamic import of the compiler bundle below:
// the cache only helps modules compiled after it is enabled. Namespace import
// (not a named one) because `enableCompileCache` does not exist on Node 20,
// where a named import of a missing builtin export is a load-time SyntaxError.
enableCliCompileCache(nodeModule);

const createRequire = nodeModule.createRequire;

declare const __JS2WASM_CLI_VERSION__: string | undefined;

function getCliVersion(): string {
  const bundledVersion = typeof __JS2WASM_CLI_VERSION__ === "string" ? __JS2WASM_CLI_VERSION__ : undefined;
  if (bundledVersion) return bundledVersion;
  const require = createRequire(import.meta.url);
  const pkg = require("../package.json") as { version?: string };
  return pkg.version ?? "0.0.0";
}

const args = process.argv.slice(2);
let explainMode: "text" | "json" | undefined;
if (args[0] === "explain") {
  args.shift();
  explainMode = "text";
}

// `--ts7` swaps the parser/checker frontend to TypeScript 7 (the Go-port,
// GA on npm; `typescript7` alias, #1288). The decision is made by `src/ts-api.ts` at
// module-load time, so the env var MUST be set before any compiler imports
// resolve. We use a dynamic import below for that reason.
if (args.includes("--ts7")) {
  process.env.JS2WASM_TS7 = "1";
}

const { compile, compileProject, entryHasRelativeImports, formatCompileExplanation, validateEmittedBinary } =
  await import("./index.js");
const { buildDefaultDefines } = await import("./compiler/define-substitution.js");
const { cliPerformanceReport } = await import("./cli-performance-report.js");
const { formatPerformanceReport, performanceSummary } = await import("./ir/text/format-performance-report.js");
const { jsHostModeRemovedError } = await import("./target-profile.js");
const { useFunctionStore } = await import("./ir/function-objects/function-stage.js");

/** (#8110) A flag of the JS host mode, which left main with #8057, is a usage error naming its branch. */
function exitJsHostModeRemoved(flag: string): never {
  console.error(`Error: ${jsHostModeRemovedError(flag).message}`);
  process.exit(1);
}

// #6794 — `-V` (capital, the npm/cargo convention) is the short version flag.
// `-v` used to mean BOTH version and verbose; this check ran first, so
// `js2wasm x.ts -v` printed the version and compiled nothing.
if (args.includes("--version") || args.includes("-V")) {
  console.log(getCliVersion());
  process.exit(0);
}

if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
  console.log(`Usage: js2wasm <input.ts> [options]
       js2wasm explain <input.ts> [--json] [options]

Compile a TypeScript file to WebAssembly (GC proposal).

Options:
  -o, --out <dir>   Output directory (default: the current working directory).
                    Also accepts --out=<dir>.
  --target <t>      Host/output target — the single host axis (#2736):
                      standalone (default) pure WasmGC, no JS host, no WASI;
                      wasi  standalone WASI Preview 1 (fd-based host calls);
                      linear  the linear-memory backend.
                    The JS host mode (web, node, deno, gc) left main with #8057
                    and lives on branch js-host-mode; naming it is an error.
  --beside-linear   Write the program for linear memory too (<name>.linear.wasm),
                    in one compile with --target standalone (#9824). IR path only.
  --standalone      Shorthand for --target standalone (pure WasmGC, no JS host,
                    no WASI). Forces nativeStrings: true and refuses to emit
                    wasm:js-string or env JS-host imports.
  --allocator <a>   Linear backend allocator (#1856): bump (default,
                    allocate-and-exit arena, smallest binary) or arena-reset
                    (safe primitive-only exported calls reclaim between calls;
                    aggregate/global escapes fall back, with explicit
                    __arena_reset/__arena_used exports retained). Linear target
                    only.
  --no-ir           Use the legacy compiler. The default is the IR path (#9177),
                    which stops with an error at what it does not support yet
                    (--link, --wit, --utf8-storage, most of Node's modules).
  --ir              Compile a program on the IR path without what it does not
                    support: that code throws when it is reached (#8980).
  --guard-keys      Let object[key] find only what the program stored, never
                    __proto__, constructor or a member of a built-in, so that
                    data cannot reach what all code shares (#9190). Always
                    compiles on the IR path.
  --freeze-built-ins Freeze Array.prototype, Object.prototype, Math and all other
                    built-ins before the program runs, so that no code can
                    change what all code shares (#9262). Always compiles on the
                    IR path.
  --omit-function-source
                    Leave the source text of functions out, which makes the
                    module smaller. A function converted to a string is then
                    "function () { [native code] }" (#9894). IR path only.
  --js-string-builtins
                    With WasmGC: copy strings between JavaScript and the module
                    with the engine's own wasm:js-string functions (#9314).
                    Faster for long strings, but the module then runs only in
                    an engine that has them. Off by default.
  --hide-time       For code you do not trust: the program cannot measure how
                    long its own code runs. Its clocks stand still while it
                    runs, and it cannot use a web page. This makes Spectre
                    attacks harder, it does not prevent them: keep secrets in
                    another process.
  --native          Write a program for this machine in place of the .wasm file:
                    the IR path, linear memory, LLVM. Building needs clang 15 or
                    newer (CC names another one); running needs nothing. Linux
                    and macOS.
  --native-cpu <c>  The processor a native program is for, by clang's name, such
                    as x86-64-v2. The default is the one it is built on.
  --native-webgpu <dir>
                    Give a native program navigator.gpu for calculations on the
                    graphics processor. <dir> is an unpacked release of
                    wgpu-native, which the program needs beside it or there.
  --threads         With --target linear: let several threads run the iterations
                    of long loops that are independent (#9566). They help once
                    startHelpers from @loopdive/js2/threads has started them.
                    The module then has a shared memory.
  --utf8-storage    Dual i8/i16 string storage (#1588): store strings proven
                    UTF-8 (literals, JSON, decoder results, ...) as i8-backed
                    Utf8String for a cheaper Component Model boundary. Implies
                    nativeStrings on the WasmGC backend. Off by default
                    (byte-identical output when off).
  --regexp-link <m> standalone IR, static (default) or separate
                    Emit <name>.regexp.wasm only for runtime RegExp code.
  --host-bridge <m> JS-host inspection/interop export surface (#4035):
                    "auto" (default) publishes it for js-host targets and omits
                    it for standalone/wasi; "always" forces it on (what a JS
                    harness that inspects the module needs); "off" forces it
                    off. These exports (__vec_*, __sget_*, __call_fn*,
                    __exn_render_*, __stdout_*, ...) are the calling convention
                    a JS host uses to read WasmGC values — and they are GC
                    roots, so wasm-opt cannot strip what they pin.
  --explain         Print the compiler-owned provider/capability report and the
                    performance report (which types are not proven, and what the
                    program does at run time instead) and do not write
                    artifacts. Equivalent to the explain subcommand.
  --explain-json    Print that report as stable schema-versioned JSON.
  --cpu-profile <f> Order the performance report by the time that a real run
                    took: a profile of the module by node --cpu-prof, compiled
                    with --no-optimize.
  --no-performance-report
                    Leave out the performance report and its file.
  --emit-wat        Also write <name>.wat, the module as text. Off by default,
                    because the text of a large program costs time and memory.
  --wat             Print the text and write no files
  --no-wat          Undo an earlier --emit-wat
  --no-dts          Skip .d.ts output
  --wit             Generate WIT interface file for Component Model
  --wit-package <p> Package name for --wit output (ns:name[@version]).
                    Implies --wit. Defaults to js2wasm:<input-basename>.
  -v, --verbose     List every dropped host-import warning individually instead
                    of collapsing them into a one-line summary (WASI/strict mode)
  -O, --optimize    Run Binaryen wasm-opt optimizer (on by default at -O3)
  -O1..-O4          Set optimization level (1-4)
  --no-optimize, -O0
                    Disable the optimizer; emit raw codegen output. Optimization
                    is ON by default; this restores the pre-#1950 behaviour.
                    (No-op when binaryen/wasm-opt is unavailable — that path
                    already degrades to a one-line note, never a failure.)
  --prefer <p>      What to prefer where they conflict: 'fast' copies more
                    small functions into their callers, 'compact' runs wasm-opt
                    -Oz in place of the -O level, 'quick-build' leaves the
                    optimizers out, for a program that runs once.
                    Default: a balance.
  --library-link <m>
                    How a program gets js2's own libraries, such as console and
                    URL: whole-program (default) compiles them with it, static
                    puts a library that was compiled before into the module
                    (default with --ir, --cache-dir and -O0 or --prefer
                    quick-build), dynamic writes that library as a file of its
                    own, which many programs share.
  --link <ns>       Leave the external namespace <ns> as link-time
                    imports (repeatable) instead of inline-lowering it. Satisfied
                    at instantiation by a preloaded provider module (e.g.
                    'wasmtime --preload <ns>=provider.wasm'). Any namespace works
                    (leave-as-import is target-neutral); on WASI,
                    '--link node:fs' additionally selects the import-and-link
                    std-IO path: the module imports
                    readSync/writeSync + its memory from node:fs (no
                    wasi_snapshot_preview1 for stream IO) and links node-fs.wasm.
                    console.log / process.std*.write lower to writeSync(1|2, ...),
                    stdin is readSync(0, ...). Off by default — every namespace is
                    inline-lowered into a self-contained module.
  --package-linking <mode>
                    npm package output for project compilation: separate
                    caches and instantiates provider Wasm modules and preserves
                    linked-consumer compiler errors without a bundled retry;
                    merge statically combines them with Binaryen wasm-merge;
                    off retains monolithic source compilation. Project API
                    calls default to automatic linking with compatibility
                    fallback.
  --cache-dir <dir> Where --package-linking caches compiled npm provider
                    modules. Default: the nearest node_modules/.cache/js2wasm,
                    else the OS user cache directory (never the source tree).
                    With --ir it also keeps the optimized functions of this
                    build, and later builds link them instead of making them
                    again. The output is the same with and without it.
                    The exception is --ir with -O0 or --prefer quick-build:
                    a program that prints objects or uses timers, web
                    classes such as URL and Response or Node's modules, but
                    no Temporal, Intl or WASI, is linked to a compiled
                    library that ships with js2. The build takes less than
                    half the time and the file has 2 to 5 MB, or 17 MB with
                    Node's modules. Not with --emit-wat.
  --emulate <env>   Emulate a host runtime's globals so they type-check without
                    @types/node. 'node' = ambient process/etc.; 'none' = off.
                    Auto-enabled (type-level only) when the source imports a
                    'node:' builtin (use 'none' to disable that); otherwise off,
                    and using process warns to add this flag (#2603).
  --no-host-imports Strict dual-mode: reject JS-host 'env' imports not on
                    the allowlist (#1524). Implied by --target wasi.
  --allow-host-imports
                    Write the module although it needs a Node module that your
                    JavaScript code has to provide. For a WASI build, also
                    disables strict dual-mode (debug-only).
  --define K=V      Substitute identifier path K with literal V before parsing.
                    Repeatable. Example:
                      --define process.env.NODE_ENV='"production"'
                    String values must include their own quotes.
  --mode <m>        Shorthand for --define-style production/development build.
                    'production' sets process.env.NODE_ENV="production" and
                    typeof process / typeof window to "undefined".
                    'development' sets process.env.NODE_ENV="development".
  --skip-semantic-diagnostics
                    Skip TypeScript SEMANTIC checking (syntax errors still
                    fail). Intended for compiling plain JavaScript packages,
                    where strict-mode type-checking reports a wall of
                    legitimate-but-irrelevant diagnostics that abort the
                    compile even though codegen would succeed — e.g. acorn's
                    'Type null is not assignable to type undefined' (#3717).
                    Type QUERIES still work; only the diagnostic gate is skipped.
  --ts7             Use TypeScript 7 (the Go-port, GA) as the parser/checker
                    frontend (experimental; full migration tracked in #1029).
                    Equivalent to JS2WASM_TS7=1.
  -q, --quiet       Suppress the post-compile "how to run" hint
  -V, --version     Print version and exit
  -h, --help        Show this help

Output files:
  <name>.wasm       WebAssembly binary
  <name>.wat        WebAssembly text format, with --emit-wat
  <name>.d.ts       TypeScript declarations
  <name>.imports.js createImports() / instantiateBytes() / wrapInstance()
                    helper — carries the export metadata wrapExports needs, so
                    a consumer gets marshalled JS values, not opaque handles
  <name>.performance.json
                    the performance report; --explain prints it as text`);
  process.exit(0);
}

let inputPath: string | undefined;
let outDir: string | undefined;
const emitWasm = true;
let emitWat = false;
let emitDts = true;
let emitPerformanceReport = true;
let cpuProfile: string | undefined;
let watOnly = false;
// #2520 — when false, collapse the (harmless, dead-code-eliminated) per-import
// "host import not on the dual-mode allowlist" warnings into a one-line summary.
// --verbose restores the full per-import listing.
let verbose = false;
let regExpLink: "static" | "separate" = "static";
// (#4035) Host-bridge export policy; "auto" resolves per target in codegen.
let hostBridge: "auto" | "always" | "off" = "auto";
// #1950 — default-on optimization for the CLI. Binaryen wasm-opt does
// materially valuable, safe work the in-compiler passes don't (small-function
// inlining, array.len-into-local, post-inline null-check cleanup, dead
// convert/drop removal). Builds opt in by default at -O3; `--no-optimize`
// restores raw output. Absence of binaryen/wasm-opt degrades gracefully to a
// one-line note (optimize.ts), never a failure. The programmatic `compile()`
// API keeps its opt-out default (no surprise behaviour change for library
// users) — only the CLI flips.
let optimize: boolean | 1 | 2 | 3 | 4 = 3;
let prefer: BuildPreference | undefined;
let libraryLink: LibraryLink | undefined;
let target: "linear" | "wasi" | "standalone" = "standalone";
let allocator: "bump" | "arena-reset" | "analysis-stack" | undefined;
let emitWit = false;
let witPackageName: string | undefined;
let quiet = false;
let utf8Storage = false;
let ir: boolean | undefined;
let guardKeys = false;
let freezeBuiltIns = false;
let omitFunctionSource = false;
let jsStringBuiltins = false;
let hideTime = false;
let besideLinear = false;
let threads = false;
// (#9357) Build an executable instead of a module.
let native = false;
let nativeOptions: { readonly cpu?: string; readonly webgpu?: string } = {};
// #1524 — dual-mode strict gate. `undefined` = let the compiler use its
// default (strict-on under `--target wasi`); `true` / `false` = explicit
// override from `--no-host-imports` / `--allow-host-imports`.
let strictNoHostImports: boolean | undefined;
// #2783 — general dynamic-linking axis: namespaces to leave as link-time
// imports (satisfied by a preloaded provider) instead of inline-lowering.
// `--link node:fs` is the spelling for what was once `--link-node-shims` (that
// alias was removed, not deprecated). WASI only; default empty keeps the
// self-contained inline path for every namespace.
const linkedNamespaces = new Set<string>();
let packageLinking: false | "separate" | "merge" | undefined;
// #6794 — explicit provider cache directory (`CompileOptions.packageCacheDir`).
let packageCacheDir: string | undefined;
// #2603 — `--emulate node`: opt into Node API emulation (ambient `process` typing).
// `emulateExplicit` records that the user passed `--emulate`/`--no-emulate`, so a
// `node:` import won't auto-enable over an explicit choice.
let emulateNode = false;
let emulateExplicit = false;
const defines: Record<string, string> = {};
// Skip TS semantic diagnostics. The option has always existed on the API
// (`CompileOptions.skipSemanticDiagnostics`) and every dogfood script that
// compiles a real npm package sets it; the CLI had no way to reach it, so
// `js2wasm <plain-js-package>` died at the diagnostic gate below on noise that
// never reaches codegen.
let skipSemanticDiagnostics = false;

for (let i = 0; i < args.length; i++) {
  const arg = args[i]!;
  if (arg === "-o" || arg === "--out" || arg.startsWith("--out=")) {
    outDir = arg.startsWith("--out=") ? arg.slice("--out=".length) : args[++i];
  } else if (arg === "--target" || arg.startsWith("--target=")) {
    // #2736 — `--target` is the single host/output axis. The JS host mode
    // (`web`, `node`, `deno`, `gc`) left main with #8057 (#8110).
    const t = arg.startsWith("--target=") ? arg.slice("--target=".length) : args[++i];
    if (t === "linear" || t === "wasi" || t === "standalone") {
      target = t;
    } else if (t === "gc" || t === "web" || t === "node" || t === "deno") {
      exitJsHostModeRemoved(`--target ${t}`);
    } else {
      console.error(`Unknown target: ${t} (expected standalone, wasi or linear)`);
      process.exit(1);
    }
  } else if (arg === "--standalone") {
    target = "standalone";
  } else if (arg === "--allocator") {
    const a = args[++i];
    if (a === "bump" || a === "arena-reset" || a === "analysis-stack") {
      allocator = a;
    } else {
      console.error(`Unknown allocator: ${a} (expected bump, arena-reset, or analysis-stack)`);
      process.exit(1);
    }
  } else if (arg === "--prefer" || arg.startsWith("--prefer=")) {
    const value = arg === "--prefer" ? args[++i] : arg.slice("--prefer=".length);
    if (!isBuildPreference(value)) {
      console.error(`Unknown preference: ${value} (expected ${BUILD_PREFERENCES.join(" or ")})`);
      process.exit(1);
    }
    prefer = value;
  } else if (arg === "--skip-semantic-diagnostics") {
    skipSemanticDiagnostics = true;
  } else if (arg === "--wat") {
    watOnly = true;
  } else if (arg === "--emit-wat" || arg === "--no-wat") {
    emitWat = arg === "--emit-wat";
  } else if (arg === "--no-dts") {
    emitDts = false;
  } else if (arg === "--wit") {
    emitWit = true;
  } else if (arg === "--wit-package") {
    const pkg = args[++i];
    if (!pkg) {
      console.error("--wit-package requires a package name argument");
      process.exit(1);
    }
    witPackageName = pkg;
    emitWit = true;
  } else if (arg.startsWith("--wit-package=")) {
    const pkg = arg.slice("--wit-package=".length);
    if (!pkg) {
      console.error("--wit-package requires a package name argument");
      process.exit(1);
    }
    witPackageName = pkg;
    emitWit = true;
  } else if (arg === "--allow-fs") {
    exitJsHostModeRemoved("--allow-fs");
  } else if (arg === "--quiet" || arg === "-q") {
    quiet = true;
  } else if (arg === "--utf8-storage") {
    utf8Storage = true;
  } else if (arg === "--native") {
    native = true;
  } else if (/^--native-(cpu|webgpu)(=|$)/.test(arg)) {
    const [option, given] = arg.split(/=(.*)/s);
    const value = given ?? args[++i];
    const isCpu = option === "--native-cpu";
    if (!value || value.startsWith("-")) {
      const wanted = isCpu ? "the name of a processor, such as x86-64-v2" : "the folder of a release of wgpu-native";
      console.error(`error: ${option} requires ${wanted}`);
      process.exit(1);
    }
    nativeOptions = { ...nativeOptions, [isCpu ? "cpu" : "webgpu"]: value };
    native = true;
  } else if (arg === "--ir" || arg === "--no-ir") {
    ir = arg === "--ir";
  } else if (arg === "--guard-keys") {
    guardKeys = true;
  } else if (arg === "--freeze-built-ins") {
    freezeBuiltIns = true;
  } else if (arg === "--omit-function-source") {
    omitFunctionSource = true;
  } else if (arg === "--js-string-builtins") {
    jsStringBuiltins = true;
  } else if (arg === "--hide-time") {
    hideTime = true;
  } else if (arg === "--library-link" || arg.startsWith("--library-link=")) {
    const value = arg === "--library-link" ? args[++i] : arg.slice("--library-link=".length);
    if (!isLibraryLink(value)) {
      console.error(`Unknown library link: ${value} (expected ${LIBRARY_LINKS.join(", ")})`);
      process.exit(1);
    }
    libraryLink = value;
  } else if (arg === "--beside-linear") {
    besideLinear = true;
  } else if (arg === "--threads") {
    threads = true;
  } else if (arg === "--link" || arg.startsWith("--link=")) {
    // #2783 — general `--link <namespace>` (repeatable): leave `<namespace>::*`
    // as link-time imports for instantiation-time satisfaction instead of
    // inline-lowering. Any external namespace works ("leave-as-import" is
    // universal); `node:fs` additionally selects the import-and-link std-IO
    // path on WASI. Other namespaces remain explicit provider imports on every
    // target.
    const ns = arg.startsWith("--link=") ? arg.slice("--link=".length) : args[++i];
    if (!ns) {
      console.error("--link requires a namespace argument (e.g. --link node:fs)");
      process.exit(1);
    }
    linkedNamespaces.add(ns);
  } else if (arg === "--package-linking" || arg.startsWith("--package-linking=")) {
    const mode = arg.startsWith("--package-linking=") ? arg.slice("--package-linking=".length) : args[++i];
    if (mode === "separate" || mode === "merge") {
      packageLinking = mode;
    } else if (mode === "off") {
      packageLinking = false;
    } else {
      console.error(`Unknown --package-linking mode: ${mode ?? "(missing)"} (expected separate, merge, or off)`);
      process.exit(1);
    }
  } else if (arg === "--cache-dir" || arg.startsWith("--cache-dir=")) {
    const dir = arg.startsWith("--cache-dir=") ? arg.slice("--cache-dir=".length) : args[++i];
    if (!dir) {
      console.error("--cache-dir requires a directory argument");
      process.exit(1);
    }
    packageCacheDir = resolve(dir);
  } else if (arg === "--emulate" || arg.startsWith("--emulate=")) {
    // #2603 — opt into (or out of) Node API emulation. `--emulate node` gives the
    // checker an ambient `process` typing so Node globals type-check without
    // @types/node; `--emulate none` opts out (and disables the `node:`-import
    // auto-enable below). An explicit choice always wins over auto-detection.
    const env = arg.startsWith("--emulate=") ? arg.slice("--emulate=".length) : args[++i];
    if (env === "node") {
      emulateNode = true;
      emulateExplicit = true;
    } else if (env === "none") {
      emulateNode = false;
      emulateExplicit = true;
    } else {
      console.error(`Unknown --emulate value: ${env ?? "(missing)"} (expected: node | none)`);
      process.exit(1);
    }
  } else if (arg === "--no-host-imports") {
    strictNoHostImports = true;
  } else if (arg === "--allow-host-imports") {
    strictNoHostImports = false;
  } else if (arg === "--regexp-link" || arg.startsWith("--regexp-link=")) {
    const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : args[++i];
    if (value !== "static" && value !== "separate") {
      console.error("Error: --regexp-link expects static | separate");
      process.exit(1);
    }
    regExpLink = value;
  } else if (arg === "--host-bridge" || arg.startsWith("--host-bridge=")) {
    // (#4035) Refuse an unknown mode loudly: silently falling back to "auto"
    // would let `--host-bridge=none` (a plausible typo for "off") ship the
    // full bridge while the caller believed it had opted out.
    const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : args[++i];
    if (value !== "auto" && value !== "always" && value !== "off") {
      console.error(`Error: --host-bridge expects auto | always | off (got ${value ?? "nothing"})`);
      process.exit(1);
    }
    hostBridge = value;
  } else if (arg === "--host-accelerator" || arg.startsWith("--host-accelerator=")) {
    exitJsHostModeRemoved("--host-accelerator");
  } else if (arg === "--no-performance-report") {
    emitPerformanceReport = false;
  } else if (arg === "--cpu-profile" || arg.startsWith("--cpu-profile=")) {
    cpuProfile = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : args[++i];
    if (!cpuProfile) {
      console.error("Error: --cpu-profile expects a file that node --cpu-prof wrote");
      process.exit(1);
    }
  } else if (arg === "--explain") {
    explainMode = "text";
  } else if (arg === "--explain-json") {
    explainMode = "json";
  } else if (arg === "--json" && explainMode !== undefined) {
    explainMode = "json";
  } else if (arg === "--verbose" || arg === "-v") {
    verbose = true;
  } else if (arg === "-O" || arg === "--optimize") {
    optimize = true;
  } else if (arg === "--no-optimize" || arg === "-O0") {
    // #1950 — explicit opt-out of the default-on optimizer.
    optimize = false;
  } else if (/^-O[1-4]$/.test(arg)) {
    optimize = parseInt(arg.slice(2)) as 1 | 2 | 3 | 4;
  } else if (arg === "--define") {
    const kv = args[++i];
    if (!kv) {
      console.error("--define requires a KEY=VALUE argument");
      process.exit(1);
    }
    const eq = kv.indexOf("=");
    if (eq < 0) {
      console.error(`--define expected KEY=VALUE, got: ${kv}`);
      process.exit(1);
    }
    defines[kv.slice(0, eq)] = kv.slice(eq + 1);
  } else if (arg.startsWith("--define=")) {
    const kv = arg.slice("--define=".length);
    const eq = kv.indexOf("=");
    if (eq < 0) {
      console.error(`--define expected KEY=VALUE, got: ${kv}`);
      process.exit(1);
    }
    defines[kv.slice(0, eq)] = kv.slice(eq + 1);
  } else if (arg === "--mode") {
    const m = args[++i];
    if (m !== "production" && m !== "development") {
      console.error(`Unknown --mode: ${m} (expected production or development)`);
      process.exit(1);
    }
    Object.assign(defines, buildDefaultDefines(m));
  } else if (arg === "--ts7") {
    // Already handled above (env var was set before dynamic import).
    // No-op here so the unknown-option fallback below doesn't trigger.
  } else if (!arg.startsWith("-")) {
    inputPath = arg;
  } else {
    console.error(`Unknown option: ${arg}`);
    process.exit(1);
  }
}

if (!inputPath) {
  // #6794 — `-v` is --verbose now; point a bare `js2wasm -v` at the version flag.
  const hint = args.includes("-v") ? " (-v is --verbose; use -V or --version for the version)" : "";
  console.error(`Error: no input file specified${hint}`);
  process.exit(1);
}

// #1856 — the bump/arena allocator only exists on the linear backend. The
// WasmGC targets delegate object lifetime to the host GC, so `--allocator`
// has nothing to act on there; reject it rather than silently ignore.
if (allocator !== undefined && target !== "linear" && !native) {
  console.error("error: --allocator requires --target linear");
  process.exit(1);
}

if (native) {
  const other = args.find((arg) =>
    /^--(target|standalone|no-ir|wat|emit-wat|wit|link|host-bridge|package-linking)\b/.test(arg),
  );
  if (other || explainMode !== undefined) {
    console.error(`error: --native cannot be combined with ${other ?? "explain"}`);
    process.exit(1);
  }
}

const absInput = resolve(inputPath);
// #6794 — a missing/unreadable input is a usage error, not a crash: one line,
// exit 1, instead of Node's `node:fs` stack trace.
let source: string;
try {
  source = readFileSync(absInput, "utf-8");
} catch (e) {
  const code = (e as { code?: string }).code;
  const reason =
    code === "ENOENT" ? "no such file" : code === "EISDIR" ? "is a directory" : ((e as Error).message ?? String(e));
  console.error(`Error: cannot read input file ${inputPath}: ${reason}`);
  process.exit(1);
}

// #2603 — auto-enable Node API emulation when the source imports a `node:`
// builtin (e.g. `import { readFile } from "node:fs"` / `require("node:path")`),
// unless the user made an explicit `--emulate`/`--no-emulate` choice. Emulation
// is type-level only (ambient Node globals); it never changes emitted wasm.
if (!emulateExplicit && !emulateNode && /['"]node:[A-Za-z0-9_./-]+['"]/.test(source)) {
  emulateNode = true;
  console.error("note: auto-enabled Node API emulation (found a `node:` import). Pass --emulate none to disable.");
}

// #2816 — strip the source extension (not just `.ts`) so a `.js`/`.mjs`/...
// input produces `<name>.wasm`, never `<name>.js.wasm`.
const name = basename(absInput).replace(/\.(ts|mts|cts|js|mjs|cjs)$/i, "");
// #2816 — default output to the CWD, not the input's directory. The examples
// ship INSIDE the installed package, so a bare `js2wasm node_modules/.../ex.ts`
// used to dump artifacts into `node_modules` (loopdive/js2wasm#389). Writing to the
// CWD keeps output in the user's working tree; `-o <dir>` still overrides.
const dir = outDir ? resolve(outDir) : process.cwd();
const programPath = resolve(dir, name);
if (native && programPath === absInput) {
  console.error(`error: the program would replace ${absInput}. Choose another directory with --out`);
  process.exit(1);
}

// The report names places in the code of a program that is compiled as one.
if (explainMode !== undefined || cpuProfile) libraryLink = "whole-program";

const irOnly = jsStringBuiltins
  ? "--js-string-builtins"
  : hideTime
    ? "--hide-time"
    : besideLinear
      ? "--beside-linear"
      : libraryLink && libraryLink !== "whole-program"
        ? `--library-link ${libraryLink}`
        : undefined;
if (irOnly && ir === false) {
  console.error(`${irOnly} works on the IR path only, without --no-ir`);
  process.exit(1);
}

const compileOptions = {
  regExpLink,
  emitWat: emitWat || watOnly,
  optimize,
  ...(prefer ? { prefer } : {}),
  ...(libraryLink ? { libraryLink } : {}),
  target,
  ...(native
    ? {
        target: "linear" as const,
        environment: "wasi" as const,
        laneWidth: "open" as const,
        webgpu: nativeOptions.webgpu !== undefined,
      }
    : {}),
  ...(allocator ? { allocator } : {}),
  ...(emitWit ? { wit: witPackageName ? { packageName: witPackageName } : true } : {}),
  ...(utf8Storage ? { utf8Storage: true } : {}),
  ...(ir === undefined ? {} : { ir }),
  ...(guardKeys ? { guardKeys: true } : {}),
  ...(freezeBuiltIns ? { freezeBuiltIns: true } : {}),
  ...(omitFunctionSource ? { omitFunctionSource } : {}),
  ...(jsStringBuiltins ? { jsStringBuiltins } : {}),
  ...(hideTime ? { hideTime } : {}),
  ...(besideLinear ? { besideLinear } : {}),
  ...(threads ? { threads } : {}),
  // (#4035) Only forward a non-default policy so `--host-bridge auto` stays
  // byte-identical to not passing the flag at all.
  ...(hostBridge !== "auto" ? { hostBridge } : {}),
  ...(linkedNamespaces.size ? { link: [...linkedNamespaces] } : {}),
  ...(packageLinking !== undefined ? { packageLinking } : {}),
  ...(packageCacheDir ? { packageCacheDir } : {}),
  ...(emulateNode ? { emulateNode: true } : {}),
  ...(emitPerformanceReport ? {} : { performanceReport: false }),
  ...(skipSemanticDiagnostics ? { skipSemanticDiagnostics: true } : {}),
  fileName: absInput,
  ...(strictNoHostImports !== undefined ? { strictNoHostImports } : {}),
  ...(Object.keys(defines).length > 0 ? { define: defines } : {}),
};

if (ir && packageCacheDir) {
  useFunctionStore(openFunctionStore(packageCacheDir));
}
// (#9263) A development build, whose size does not count, goes on finished libraries where nobody chose.
const isDevelopmentBuild = ir && packageCacheDir && (optimize === false || prefer === "quick-build");
const usesLibraries = libraryLink ? libraryLink !== "whole-program" : isDevelopmentBuild;
if (usesLibraries) {
  const { useLibraryStore } = await import("./ir-option/compiled-library-store.js");
  useLibraryStore(openLibraryStore(packageCacheDir ?? defaultCacheDir(dirname(absInput), "")));
}

// #2771 — a single-file `compile()` reads exactly ONE file and strips every
// import, so an entry that imports a relative `./helper` module leaves those
// bindings unresolved (they lower to bogus `env.*` host imports the WASI gate
// rejects). When the entry statically imports/`require`s a relative module,
// route to the multi-file bundler (`compileProject`), which resolves the
// relative deps from disk through the TS program AND lowers cross-file
// `node:fs`/WASI fd IO (compileMultiSource, #2771). Entries with no relative
// import stay on the single-source path — byte-identical to before.
const result =
  packageLinking !== undefined || entryHasRelativeImports(source)
    ? await compileProject(absInput, compileOptions)
    : await compile(source, compileOptions);

/** Waits until a pipe has taken the whole text: `process.exit` drops the rest. A reader such as `head` may close it early. */
async function print(text: string): Promise<void> {
  process.stdout.on("error", () => process.exit(0));
  await new Promise<void>((done) => process.stdout.write(text, () => done()));
}

/** The program for linear memory, if one was asked for. */
const { linear } = result;

const printDiagnostic = (e: (typeof result.errors)[number]): void => {
  const severity = e.severity === "warning" ? "warning" : "error";
  // #1929 — prefer the diagnostic's own source file when present (multi-file
  // compiles report errors from imported files, not just the entry).
  const where = e.file ?? absInput;
  console.error(`${where}:${e.line}:${e.column} - ${severity}: ${e.message}`);
};

for (const { success, errors } of linear ? [result, linear] : [result]) {
  if (success) continue;
  for (const e of errors) printDiagnostic(e);
  process.exit(1);
}

// #6794 — a successful compile can still carry error-severity diagnostics: the
// compiler TOLERATES type errors codegen does not depend on (e.g. TS2678 on a
// `switch` case that can never match). They were dropped here, so the CLI
// wrote its artifacts, printed nothing and exited 0. Print them; the exit code
// stays 0 because the emitted module is valid (policy documented in docs/cli.md).
const toleratedErrors = result.errors.filter((e) => e.severity !== "warning");
for (const e of toleratedErrors) printDiagnostic(e);
if (toleratedErrors.length > 0) {
  console.error(`note: ${toleratedErrors.length} error-severity diagnostic(s) above did not block compilation.`);
}

// Print any warnings (e.g. wasm-opt not available). Error-severity entries
// were printed above.
//
// #2520 — the per-import "Host import "env.X" … not on the dual-mode allowlist"
// warnings are noise: under --target wasi essentially any program trips ~60 of
// them (anything referencing Uint8Array/Date/Map/… pulls in the whole ambient
// global surface), and those imports are dropped and dead-code-eliminated — they
// never reach the .wasm. The authoritative check is the emit-time leak scan
// (reportLeakedHostImports, severity "error"), which only fires if a host
// import actually survives into the binary. So collapse these into a one-line
// summary by default; --verbose restores the full per-import listing.
const isAllowlistWarning = (msg: string): boolean => msg.includes("not on the dual-mode allowlist");
// (#9006) What survived into the module is listed in one line below, from the module itself.
const LEAK_CODES: ReadonlySet<unknown> = new Set(["host-import-leak", "missing-node-module"]);
let suppressedAllowlist = 0;
// #2603 follow-up — collapse identical warning messages to a single line. A Node
// global / builtin used N times (e.g. `process` without `--emulate node`)
// otherwise prints N identical "Cannot find name 'X'" warnings. Dedupe by message
// text (first-seen order preserved), appending a count when it repeated.
const warnCounts = new Map<string, number>();
for (const e of result.errors) {
  if (e.severity !== "warning" || (LEAK_CODES.has(e.code) && !verbose)) continue;
  if (!verbose && isAllowlistWarning(e.message)) {
    suppressedAllowlist++;
    continue;
  }
  warnCounts.set(e.message, (warnCounts.get(e.message) ?? 0) + 1);
}
for (const [msg, count] of warnCounts) {
  console.error(count > 1 ? `warning: ${msg} (${count}×)` : `warning: ${msg}`);
}
if (suppressedAllowlist > 0) {
  console.error(
    `warning: ${suppressedAllowlist} host import(s) not on the dual-mode allowlist were dropped ` +
      `(no-op under WASI/strict mode; not in the emitted .wasm). Re-run with --verbose to list them.`,
  );
}

// #3338 — refuse to publish an invalid primary artifact. `result.success`
// means codegen completed, NOT that the binary validates: on wasm-opt failure
// the optimizer emits a warning and preserves the original (possibly invalid)
// bytes (src/optimize.ts), and `--no-optimize` ships raw codegen with no
// validator at all. Without this guard the CLI exits 0 and writes an
// uninstantiable `.wasm` (plus `.wat`/`.d.ts`/imports helper). Validate the
// final binary once here — before the `--wat` stdout path and before any
// output file is written — so a malformed artifact never escapes with a
// success exit code. Optimizer-availability warnings stay nonfatal because the
// preserved binary they fall back to still reaches this check and validates.
// (#4420) Shared with the compiler's `validate` gate and the optimizer's
// own output check — `validateEmittedBinary` owns the validate-then-recover-the-
// engine-detail idiom (including the BufferSource cast TS 5.7+ requires).
// (#6776) The compile gate is now on by default, so a codegen-invalid module
// already failed above with its `invalid-module` error. This check stays for
// the FINAL artifact: a `--package-linking merge` bundle is assembled after
// the compile pipeline and is not covered by that gate.
const cliValidation = validateEmittedBinary(result.binary);
if (!cliValidation.valid) {
  console.error(
    `${absInput}: error: emitted WebAssembly failed validation and was not written` +
      (cliValidation.detail ? ` — ${cliValidation.detail}` : ""),
  );
  process.exit(1);
}

let performance: PerformanceReport | undefined;
try {
  performance = cliPerformanceReport(result, cpuProfile);
} catch (error) {
  console.error(`Error: ${(error as Error).message}`);
  process.exit(1);
}

if (explainMode !== undefined) {
  if (!result.explanation) {
    console.error(`${absInput}: error: compiler did not produce an explanation record`);
    process.exit(1);
  }
  await print(
    explainMode === "json"
      ? `${JSON.stringify({ ...result.explanation, performance }, null, 2)}\n`
      : formatCompileExplanation(result.explanation) + (performance ? `\n${formatPerformanceReport(performance)}` : ""),
  );
  process.exit(0);
}

// (#9006) The CLI has no JavaScript embedder: a module that asks for Node could not start.
const missingNode = strictNoHostImports === false ? [] : result.errors.filter((e) => e.code === "missing-node-module");
if (missingNode.length > 0) {
  for (const { message } of missingNode) console.error(`${absInput}: error: ${message}`);
  console.error("Nothing was written. Pass --allow-host-imports if your JavaScript code provides the imports.");
  process.exit(1);
}

if (watOnly) {
  await print(result.wat);
  process.exit(0);
}

mkdirSync(dir, { recursive: true });
if (native) {
  const { buildExecutable, NativeBuildError } = await import("./native/build-executable.js");
  const { NativeUnsupportedError } = await import("./native/decode-module.js");
  try {
    const { compiler } = buildExecutable(result.binary, programPath, nativeOptions);
    console.log(`${programPath}  (${statSync(programPath).size} bytes, built with ${compiler})`);
  } catch (error) {
    if (!(error instanceof NativeBuildError || error instanceof NativeUnsupportedError)) throw error;
    const reason =
      error instanceof NativeUnsupportedError ? `native programs do not support ${error.message}` : error.message;
    console.error(`${absInput}: error: ${reason}`);
    process.exit(1);
  }
  process.exit(0);
}

let emittedWasmPath: string | undefined;
if (emitWasm) {
  const wasmPath = resolve(dir, `${name}.wasm`);
  writeFileSync(wasmPath, result.binary);
  console.log(`${wasmPath}  (${result.binary.byteLength} bytes)`);
  if (result.regExpModule) {
    const enginePath = resolve(dir, `${name}.regexp.wasm`);
    writeFileSync(enginePath, result.regExpModule);
    console.log(`${enginePath}  (${result.regExpModule.byteLength} bytes)`);
  }
  if (result.libraryModule) {
    const libraryPath = resolve(dir, `${result.libraryModule.name}.wasm`);
    writeFileSync(libraryPath, result.libraryModule.binary);
    console.log(`${libraryPath}  (${result.libraryModule.binary.byteLength} bytes, the same for other programs)`);
  }
  emittedWasmPath = wasmPath;
}

if (linear) {
  const wasmPath = resolve(dir, `${name}.linear.wasm`);
  writeFileSync(wasmPath, linear.binary);
  console.log(`${wasmPath}  (${linear.binary.byteLength} bytes)`);
  const helperPath = resolve(dir, `${name}.linear.imports.js`);
  writeFileSync(helperPath, linear.importsHelper);
  console.log(`${helperPath}  (${linear.importsHelper.length} chars)`);
}

if (result.wat) {
  const watPath = resolve(dir, `${name}.wat`);
  writeFileSync(watPath, result.wat);
  console.log(`${watPath}  (${result.wat.length} chars)`);
}

if (emitDts) {
  const dtsPath = resolve(dir, `${name}.d.ts`);
  writeFileSync(dtsPath, result.dts);
  console.log(`${dtsPath}  (${result.dts.length} chars)`);
}

{
  const helperPath = resolve(dir, `${name}.imports.js`);
  writeFileSync(helperPath, result.importsHelper);
  console.log(`${helperPath}  (${result.importsHelper.length} chars)`);
}

if (performance) {
  const reportPath = resolve(dir, `${name}.performance.json`);
  writeFileSync(reportPath, `${JSON.stringify(performance)}\n`);
  console.log(`${reportPath}  (${performanceSummary(performance)})`);
}

if (emitWit && result.wit) {
  const witPath = resolve(dir, `${name}.wit`);
  writeFileSync(witPath, result.wit);
  console.log(`${witPath}  (${result.wit.length} chars)`);
}

// Post-compile run hint (#1590): every target is pure Wasm, runnable directly
// under Wasmtime with the proposal flags this compiler emits — gc,
// function-references, tail-call, exceptions (reference-types is on by
// default). Do NOT recommend `-W all-proposals=y`: it also enables the
// stack-switching proposal, which wasmtime 44/45 rejects at module load with
// "the wasm_stack_switching feature is not supported on this compiler
// configuration" and exits before running anything (#2511). Suppress with
// --quiet for scripted use.
const { libraryModule } = result;
// A program beside its library asks its host through that.
const imported = libraryModule
  ? result.imports
  : WebAssembly.Module.imports(new WebAssembly.Module(result.binary as BufferSource));
const toProvide = imported
  .filter(({ module }) => module !== "wasi_snapshot_preview1" && !linkedNamespaces.has(module))
  .map(({ module, name }) => `${module}.${name}`);
if (libraryModule && !quiet) {
  console.log(
    `Pass the bytes of ${libraryModule.name}.wasm as options.libraryModule to instantiateBytes in ${name}.imports.js.`,
  );
}
if (toProvide.length > 0) {
  console.error(`warning: the module starts only where these imports are provided: ${toProvide.join(", ")}`);
} else if (!quiet && result.regExpModule) {
  console.log(
    `Pass the bytes of ${name}.regexp.wasm as options.regExpModule to instantiateBytes in ${name}.imports.js.`,
  );
} else if (!quiet && threads) {
  console.log("\nTo run it with more threads: startHelpers from @loopdive/js2/threads, in Node or a web page");
} else if (!quiet && emittedWasmPath && !libraryModule) {
  console.log(`\nTo run: wasmtime -W gc=y,function-references=y,tail-call=y,exceptions=y ${emittedWasmPath}`);
}
