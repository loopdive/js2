#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { serialize } from "node:v8";
import * as nodeModule from "node:module";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { enableCliCompileCache } from "./cli-compile-cache.js";
import { ensureHeapFor } from "./cli-heap.js";
import { isWasiVersion, wasiFormat, type WasiVersion } from "./shared/contracts/wasi-version.js";
import { requestsModule, wasmCommand } from "./cli/output.js";
import { nativeSetting, type NativeSettings } from "./cli/native-options.js";
import { profileConflict } from "./native/execution-profile.js";
import { sourceFilePath } from "./cli/source-file.js";
import { batchFunctionStore, openFunctionStore } from "./cli-function-store.js";
import { openLibraryStore } from "./cli-library-store.js";
import { defaultCacheDirectory, openCacheDirectory } from "./cli-cache-directory.js";
import { type DriverAnswer, inspectDriver, PROGRAM_SUFFIX } from "./native/clang.js";
import type { NativeResult } from "./native/build-executable.js";
import type { CompileOptions, CompileResult } from "./index.js";
import type { PerformanceReport } from "./ir/text/performance-report.js";
import { isPackageLink, PACKAGE_LINKS, type PackageLink } from "./shared/contracts/package-link.js";
import { type ReachRequest, reachRequest, runReach } from "./reach/command-line.js";
import { isLibraryLink, LIBRARY_LINKS, type LibraryLink } from "./shared/contracts/library-link.js";
import {
  BUILD_PREFERENCES,
  type BuildPreference,
  isBuildPreference,
  type ModuleOptimizer,
} from "./shared/contracts/build-preference.js";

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
const wasm = wasmCommand(process.argv[1] ?? process.execPath);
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

const { buildDefaultDefines } = await import("./compiler/define-substitution.js");
const { cliPerformanceReport } = await import("./cli-performance-report.js");
const { formatPerformanceReport, performanceSummary } = await import("./ir/text/format-performance-report.js");
const { jsHostModeRemovedError } = await import("./target-profile.js");
const { useBuildStore } = await import("./ir-option/build-store.js");

/** (#8896) What only the compiler before the IR path had. */
const OLDER_COMPILER_FLAGS: ReadonlySet<string> = new Set([
  "--no-host-imports",
  "--no-ir",
  "--allocator",
  "--allow-host-imports",
  "--link",
  "--package-linking",
  "--utf8-storage",
]);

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
  console.log(`Usage: js2 <input.ts> [options]
       js2wasm <input.ts> [options]
       js2 explain <input.ts> [--json] [options]

Compile JavaScript or TypeScript. js2 builds a native executable by default.
js2wasm defaults to standalone WasmGC, like js2 --standalone.

Options:
  -o, --out <dir>   Output directory (default: the current working directory).
                    Also accepts --out=<dir>.
  --target <t>      Host/output target — the single host axis (#2736):
                      standalone  pure WasmGC, no JS host, no WASI;
                      wasi  WASI command (default 0.1, see --wasi-version);
                      linear  the linear-memory backend.
                    The JS host mode (web, node, deno, gc) left main with #8057
                    and lives on branch js-host-mode; naming it is an error.
  --beside-linear   Write the program for linear memory too (<name>.linear.wasm),
                    in one compile with --target standalone or wasi (#9824).
  --beside-native   Write the program for this machine too (<name>, see
                    --native), in one compile with --target wasi (#9915).
  --standalone      Shorthand for --target standalone (WasmGC without
                    WASI). Internal strings use the native representation.
  --ir              Compile a program without what the compiler does not support
                    yet: that code throws when it is reached (#8980). Without the
                    flag such code is an error.
  --experimental-decorators
                    Run the decorators of TypeScript files as TypeScript's older
                    ones, as the setting experimentalDecorators does (#10162).
  --guard-keys      Let object[key] find only what the program stored, never
                    __proto__, constructor or a member of a built-in, so that
                    data cannot reach what all code shares (#9190).
  --freeze-built-ins Freeze Array.prototype, Object.prototype, Math and all other
                    built-ins before the program runs, so that no code can
                    change what all code shares (#9262).
  --reach           List what the code of each npm package in the program can
                    reach (network, files, environment, global variables,
                    built-ins), and where js2 cannot tell. Builds nothing.
  --accept-reach <f>
                    Print that list and write it to the file <f>, to be kept
                    with the source. Builds nothing.
  --check-reach <f> Stop the build where a package reaches more than <f> says,
                    for example after an update.
  --omit-function-source
                    Leave the source text of functions out, which makes the
                    module smaller. A function converted to a string is then
                    "function () { [native code] }" (#9894).
  --no-quickjs      Leave QuickJS out: an eval or Function whose text is known
                    only at run time then throws an EvalError. By default js2
                    puts QuickJS into a program with such a call (#10218).
  --direct-intl     Use host Intl for eligible private formatters on JS hosts.
                    Requires wasm:js-string. Ignored for native and WASI.
  --js-string-builtins
                    Pass JS strings at the boundary on standalone and linear.
                    Requires wasm:js-string and GC arrays in the JS engine.
                    Off by default. Leave off for native and WASI hosts.
  --hide-time       For code you do not trust: the program cannot measure how
                    long its own code runs. Its clocks stand still while it
                    runs, and it cannot use a web page. This makes Spectre
                    attacks harder, it does not prevent them: keep secrets in
                    another process.
  --evaluate-start  Run all top-level code while compiling, however long it
                    takes (up to some minutes) and however much it leaves in
                    memory. The module then begins with the result. By default
                    only what takes seconds and leaves up to 1 MB does. A
                    warning says if the code has to stay (always with WASI).
  --native          Write a program for this machine (the default for js2):
                    linear memory, LLVM. Building needs clang 15 or
                    newer (CC names another one). Linux, macOS and Windows.
  --native-cpu <c>  The processor a native program is for, by clang's name, such
                    as x86-64-v2. The default is the one it is built on.
  --native-profile-generate
                    Instrument the native build. Run it on representative input
                    with LLVM_PROFILE_FILE set, then merge with llvm-profdata.
  --native-profile-use <file>
                    Optimize a native build with the merged LLVM profile.
  --native-webgpu <dir>
                    Give a native program navigator.gpu for calculations on the
                    graphics processor. <dir> is an unpacked release of
                    wgpu-native, which the program needs beside it or there.
  --threads         With --target linear: let several threads run the iterations
                    of long loops that are independent (#9566). They help once
                    startHelpers from @loopdive/js2/threads has started them.
                    The module then has a shared memory.
  --regexp-link <m> standalone, static (default) or separate
                    Emit <name>.regexp.wasm only for runtime RegExp code.
  --host-bridge <m> "auto" (default) exports what wrapCompiledExports() needs to
                    carry strings, arrays and objects; "off" leaves it out, so
                    that only functions of numbers can be called (#4035).
  --explain         Print the compiler-owned provider/capability report and the
                    performance report (which types are not proven, and what the
                    program does at run time instead) and do not write
                    artifacts. Equivalent to the explain subcommand.
  --explain-json    Print that report as stable schema-versioned JSON.
  --cpu-profile <f> Order the performance report by the time that a real run
                    took: a profile of the module by node --cpu-prof, compiled
                    with --no-optimize.
  --train <file>    Run the program on sample data while it is compiled, and
                    order its code by what runs often, as V8 does while it
                    runs JavaScript. <file> is a JavaScript module whose default
                    export gets the program's exports and calls them:
                      export default ({ parse }) => parse("some text");
                    For standalone and linear modules without imports.
                    With --native it gets the path of the program, starts it,
                    uses it as in real life and waits for its end. SIGTERM ends
                    a server, but not on Windows. Not for programs with
                    workers. See examples/http-server/train.mjs.
  --no-performance-report
                    Leave out the performance report and its file.
  --emit-wat        Also write <name>.wat, the module as text. Off by default,
                    because the text of a large program costs time and memory.
  --wat             Print the text and write no files
  --no-wat          Undo an earlier --emit-wat
  --no-dts          Skip .d.ts output
  --wasi-version <version>
                    With --target wasi, select 0.1 (core), 0.2, 0.3 or latest
                    (component). For 0.3, a patch release can also be selected.
  --component       Write a WebAssembly component (WASI 0.2 by default for commands).
  --component-jspi  Build for jco with JS Promise Integration. Implies --component.
  --component-link <name=file>  Bind a WIT import to a component. Implies --component.
  --wit             Write the WIT interface alongside the binary.
  --wit-package <p> Set the WIT package (ns:name[@version]). Implies --wit.
  -v, --verbose     Accepted without effect
  -O, --optimize    Run Binaryen wasm-opt optimizer (on by default at -O3)
  -O1..-O4          Set optimization level (1-4)
  --no-optimize, -O0
                    Disable optimization, including native clang optimization.
                    Native builds use clang -O3 by default and -O0 with this
                    option or --prefer quick-build.
  --prefer <p>      What to prefer where they conflict: 'fast' copies more
                    small functions into their callers, 'compact' runs wasm-opt
                    -Oz in place of the -O level, 'quick-build' leaves the
                    optimizers out, for a program that runs once.
                    Default: a balance.
  --optimizer llvm  With --target linear: LLVM optimizes the module before
                    wasm-opt does. Often faster, larger, and a longer build.
                    Needs clang 18 or newer and fails without it.
  --library-link <m>
                    How a program gets js2's own libraries, such as console and
                    URL: whole-program (default) compiles them with it, static
                    puts a library that was compiled before into the module
                    (default with --cache-dir and -O0 or --prefer
                    quick-build), dynamic writes that library as a file of its
                    own, which many programs share.
  --package-link <m>
                    How a program gets its npm packages: whole-program
                    (default) compiles and optimizes them with it, static
                    compiles each once and joins the finished parts, so a
                    build after an edit takes seconds. The program runs
                    slower where it calls its packages often.
  --watch           Keep the compiler loaded and rebuild when the entry
                    or an imported file changes. Stop with Ctrl+C.
  --cache-dir <dir> Keep this build and its optimized functions here. A later
                    build of the same program takes the whole of it, another
                    one links the functions that did not change. On Linux and
                    macOS --native also keeps clang objects. The
                    output is the same with and without it. The exception is
                    -O0 or --prefer quick-build: a program that prints objects
                    or uses timers, web classes such as URL and Response or
                    Node's modules, but no Temporal, Intl or WASI, is linked to
                    a compiled library that ships with js2. The build takes less
                    than half the time and the file has 2 to 5 MB, or 17 MB with
                    Node's modules. Not with --emit-wat.
  --emulate <env>   Emulate a host runtime's globals so they type-check without
                    @types/node. 'node' = ambient process/etc.; 'none' = off.
                    Auto-enabled (type-level only) when the source imports a
                    'node:' builtin (use 'none' to disable that); otherwise off,
                    and using process warns to add this flag (#2603).
  --define K=V      Substitute identifier path K with literal V before parsing.
                    Repeatable. Example:
                      --define process.env.NODE_ENV='"production"'
                    String values must include their own quotes.
  --mode <m>        Shorthand for --define-style production/development build.
                    'production' sets process.env.NODE_ENV="production" and
                    typeof process / typeof window to "undefined".
                    'development' sets process.env.NODE_ENV="development".
  --check-types     Report the type errors of TypeScript files, as tsc does.
                    Without it a wrong type behaves as in JavaScript.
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
  <name>            Native executable (.exe on Windows)
  <name>.wasm       Core module, or component with --component or WASI 0.2+
  <name>.wit        Interface with --wit or --wit-package
  <name>.wat        WebAssembly text format, with --emit-wat
  <name>.d.ts       TypeScript declarations for core modules
  <name>.imports.js Core module createImports() / instantiateBytes() / wrapInstance()
                    helper — carries the export metadata wrapExports needs, so
                    a consumer gets marshalled JS values, not opaque handles
  <name>.performance.json
                    the performance report; --explain prints it as text`);
  process.exit(0);
}

let inputPath: string | undefined;
let outDir: string | undefined;
let emitWat = false;
let emitDts = true;
let component = false;
let componentJspi = false;
const providers = new Map<string, Uint8Array>();
const providerFiles = new Map<string, Uint8Array>();
let wasiVersion: WasiVersion | undefined;
let wit: boolean | { packageName: string } = false;
let emitPerformanceReport = true;
let cpuProfile: string | undefined;
let trainingFile: string | undefined;
let watOnly = false;
let regExpLink: "static" | "separate" = "static";
// (#4035) Host-bridge export policy; "auto" resolves per target in codegen.
let hostBridge: "auto" | "off" = "auto";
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
let packageLink: PackageLink | undefined;
let optimizer: ModuleOptimizer | undefined;
let target: "linear" | "wasi" | "standalone" = "standalone";
let quiet = false;
let ir = false;
let guardKeys = false;
let experimentalDecorators = false;
let freezeBuiltIns = false;
let reach: ReachRequest | undefined;
let omitFunctionSource = false;
let hasQuickJs = true;
let directIntl = false;
let jsStringBuiltins = false;
let hideTime = false;
let evaluateStart = false;
let besideLinear = false;
let besideNative = false;
let threads = false;
let watch = false;
let native = false;
const flags: string[] = [];
let nativeOptions: NativeSettings = {};
// Where builds keep what later builds can use again.
let cacheDirectory: string | undefined;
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
let checkTypes = false;

for (let i = 0; i < args.length; i++) {
  const arg = args[i]!;
  if (arg.startsWith("-")) flags.push(arg);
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
  } else if (arg === "--prefer" || arg.startsWith("--prefer=")) {
    const value = arg === "--prefer" ? args[++i] : arg.slice("--prefer=".length);
    if (!isBuildPreference(value)) {
      console.error(`Unknown preference: ${value} (expected ${BUILD_PREFERENCES.join(" or ")})`);
      process.exit(1);
    }
    prefer = value;
  } else if (arg === "--optimizer" || arg.startsWith("--optimizer=")) {
    const value = arg === "--optimizer" ? args[++i] : arg.slice("--optimizer=".length);
    if (value !== "llvm") {
      console.error(`Unknown optimizer: ${value} (expected llvm)`);
      process.exit(1);
    }
    optimizer = value;
  } else if (arg === "--check-types") {
    checkTypes = true;
  } else if (arg === "--skip-semantic-diagnostics") {
    skipSemanticDiagnostics = true;
  } else if (arg === "--wat") {
    watOnly = true;
  } else if (arg === "--emit-wat" || arg === "--no-wat") {
    emitWat = arg === "--emit-wat";
  } else if (arg === "--no-dts") {
    emitDts = false;
  } else if (arg === "--component-jspi") {
    component = componentJspi = true;
  } else if (arg === "--wasi-version" || arg.startsWith("--wasi-version=")) {
    const value = arg === "--wasi-version" ? args[++i] : arg.slice("--wasi-version=".length);
    if (!isWasiVersion(value)) {
      console.error(`error: --wasi-version expects 0.1, 0.2, 0.3 or latest, got ${value ?? "no value"}`);
      process.exit(1);
    }
    wasiVersion = value;
  } else if (arg === "--component") {
    component = true;
  } else if (arg === "--component-link" || arg.startsWith("--component-link=")) {
    const pair = arg === "--component-link" ? args[++i] : arg.slice("--component-link=".length);
    const split = pair?.indexOf("=") ?? -1;
    if (
      !pair ||
      split < 1 ||
      split === pair.length - 1 ||
      pair.startsWith("-") ||
      providers.has(pair.slice(0, split))
    ) {
      console.error("error: --component-link requires a unique name=file");
      process.exit(1);
    }
    const path = resolve(pair.slice(split + 1));
    try {
      const data = providerFiles.get(path) ?? readFileSync(path);
      providers.set(pair.slice(0, split), data);
      providerFiles.set(path, data);
    } catch (error) {
      console.error("error: --component-link: " + String(error));
      process.exit(1);
    }
    component = true;
  } else if (arg === "--wit") {
    wit ||= true;
  } else if (arg === "--wit-package" || arg.startsWith("--wit-package=")) {
    const packageName = arg === "--wit-package" ? args[++i] : arg.slice("--wit-package=".length);
    if (!packageName || packageName.startsWith("-")) {
      console.error("error: --wit-package requires ns:name[@version]");
      process.exit(1);
    }
    wit = { packageName };
  } else if (arg === "--allow-fs") {
    exitJsHostModeRemoved("--allow-fs");
  } else if (arg === "--watch") {
    watch = true;
  } else if (arg === "--quiet" || arg === "-q") {
    quiet = true;
  } else if (arg === "--native") {
    native = true;
  } else if (/^--native-(cpu|webgpu|profile-generate|profile-use)(=|$)/.test(arg)) {
    const setting = nativeSetting(nativeOptions, arg, () => args[++i]);
    if (typeof setting === "string") {
      console.error(`error: ${setting}`);
      process.exit(1);
    }
    nativeOptions = setting;
  } else if (arg === "--ir") {
    ir = true;
  } else if (arg === "--guard-keys") {
    guardKeys = true;
  } else if (arg === "--experimental-decorators") {
    experimentalDecorators = true;
  } else if (arg === "--freeze-built-ins") {
    freezeBuiltIns = true;
  } else if (["--reach", "--accept-reach", "--check-reach"].includes(arg.split("=")[0]!)) {
    const request = reachRequest(arg, () => args[++i]);
    if (typeof request === "string") {
      console.error(`error: ${request}`);
      process.exit(1);
    }
    reach = request;
  } else if (arg === "--omit-function-source") {
    omitFunctionSource = true;
  } else if (arg === "--no-quickjs") {
    hasQuickJs = false;
  } else if (arg === "--direct-intl") {
    directIntl = true;
  } else if (arg === "--js-string-builtins") {
    jsStringBuiltins = true;
  } else if (arg === "--hide-time") {
    hideTime = true;
  } else if (arg === "--evaluate-start") {
    evaluateStart = true;
  } else if (arg === "--library-link" || arg.startsWith("--library-link=")) {
    const value = arg === "--library-link" ? args[++i] : arg.slice("--library-link=".length);
    if (!isLibraryLink(value)) {
      console.error(`Unknown library link: ${value} (expected ${LIBRARY_LINKS.join(", ")})`);
      process.exit(1);
    }
    libraryLink = value;
  } else if (arg === "--package-link" || arg.startsWith("--package-link=")) {
    const value = arg === "--package-link" ? args[++i] : arg.slice("--package-link=".length);
    if (!isPackageLink(value)) {
      console.error(`Unknown package link: ${value} (expected ${PACKAGE_LINKS.join(", ")})`);
      process.exit(1);
    }
    packageLink = value;
  } else if (arg === "--beside-linear") {
    besideLinear = true;
  } else if (arg === "--beside-native") {
    besideNative = true;
  } else if (arg === "--threads") {
    threads = true;
  } else if (arg === "--cache-dir" || arg.startsWith("--cache-dir=")) {
    const dir = arg.startsWith("--cache-dir=") ? arg.slice("--cache-dir=".length) : args[++i];
    if (!dir) {
      console.error("--cache-dir requires a directory argument");
      process.exit(1);
    }
    cacheDirectory = resolve(dir);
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
    if (value !== "auto" && value !== "off") {
      console.error(`Error: --host-bridge expects auto | off (got ${value ?? "nothing"})`);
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
  } else if (arg === "--train" || arg.startsWith("--train=")) {
    trainingFile = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : args[++i];
    if (!trainingFile) {
      console.error("error: --train expects a JavaScript file");
      process.exit(1);
    }
  } else if (arg === "--explain") {
    explainMode = "text";
  } else if (arg === "--explain-json") {
    explainMode = "json";
  } else if (arg === "--json" && explainMode !== undefined) {
    explainMode = "json";
  } else if (arg === "--verbose" || arg === "-v") {
    // It listed the host imports the older compiler dropped. Accepted, so that build scripts go on.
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
  } else if (OLDER_COMPILER_FLAGS.has(arg.split("=")[0]!)) {
    console.error(`Error: ${arg} asks for the older compiler, which js2 0.71 is the last release to have`);
    process.exit(1);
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

const moduleFlag = flags.find((arg) =>
  /^--(target|standalone|wat|emit-wat|component|wit|host-bridge|optimizer)\b/.test(arg),
);
native ||= !besideNative && Object.keys(nativeOptions).length > 0;
if (native && (moduleFlag || explainMode)) {
  console.error(`error: --native cannot be combined with ${moduleFlag ?? "explain"}`);
  process.exit(1);
}
native ||= !(
  wasm ||
  moduleFlag ||
  explainMode ||
  besideNative ||
  libraryLink === "dynamic" ||
  flags.some(requestsModule)
);

if (besideNative) {
  const other = flags.find((arg) => /^--(native|native-webgpu|wat)(=|$)/.test(arg));
  if (other || explainMode !== undefined) {
    console.error(`error: --beside-native cannot be combined with ${other ?? "explain"}`);
    process.exit(1);
  }
  if (target !== "wasi") {
    console.error("error: --beside-native requires --target wasi");
    process.exit(1);
  }
}

if (wasiVersion && target !== "wasi") {
  console.error("error: --wasi-version requires --target wasi");
  process.exit(1);
}
component ||= wasiVersion !== undefined && wasiFormat(wasiVersion) !== "0.1";

if (component && (watOnly || emitWat || explainMode !== undefined)) {
  console.error("error: --component cannot be combined with --wat, --emit-wat or explain");
  process.exit(1);
}

if (watch && (reach || explainMode !== undefined || watOnly)) {
  console.error("error: --watch cannot be combined with --reach, explain or --wat");
  process.exit(1);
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
await ensureHeapFor(source);

// #2816 — strip the source extension (not just `.ts`) so a `.js`/`.mjs`/...
// input produces `<name>.wasm`, never `<name>.js.wasm`.
const name = basename(absInput).replace(/\.(ts|mts|cts|js|mjs|cjs)$/i, "");
// #2816 — default output to the CWD, not the input's directory. The examples
// ship INSIDE the installed package, so a bare `js2wasm node_modules/.../ex.ts`
// used to dump artifacts into `node_modules` (loopdive/js2wasm#389). Writing to the
// CWD keeps output in the user's working tree; `-o <dir>` still overrides.
const dir = outDir ? resolve(outDir) : process.cwd();
const programPath = resolve(dir, `${name}${PROGRAM_SUFFIX}`);
if ((native || besideNative) && programPath === absInput) {
  console.error(`error: the program would replace ${absInput}. Choose another directory with --out`);
  process.exit(1);
}

// The report names places in the code of a program that is compiled as one.
if (explainMode !== undefined || cpuProfile) {
  libraryLink = "whole-program";
  packageLink = undefined;
}

// Neither a standalone executable nor WAT on stdout writes the report. Keep it for profile checks and explain.
if ((native || watOnly) && !cpuProfile && !explainMode) emitPerformanceReport = false;

let train: CompileOptions["train"];
let nativeTrain: Awaited<ReturnType<typeof import("./cli/training.js").loadNativeTraining>> | undefined;
if (trainingFile) {
  const { loadNativeTraining, loadTraining, trainingConflict } = await import("./cli/training.js");
  const conflict = trainingConflict({
    "--beside-native": besideNative,
    "--native-webgpu": nativeOptions.webgpu,
    "--native-profile-generate and --native-profile-use": nativeOptions.profile,
    "--target wasi": target === "wasi",
    "--component": component,
    "--cache-dir": cacheDirectory,
    "--no-optimize": optimize === false,
    "--prefer quick-build": prefer === "quick-build",
  });
  try {
    if (conflict) throw new Error(conflict);
    if (native) nativeTrain = await loadNativeTraining(trainingFile);
    else train = await loadTraining(trainingFile);
  } catch (error) {
    console.error(`error: ${(error as Error).message}`);
    process.exit(1);
  }
}

const compileOptions: CompileOptions = {
  ...(train && { train }),
  regExpLink,
  ...(component && {
    component:
      providers.size || componentJspi
        ? { jspi: componentJspi, link: providers.size ? Object.fromEntries(providers) : undefined }
        : true,
  }),
  ...(wasiVersion && { wasiVersion }),
  ...(wit && { wit }),
  emitWat: emitWat || watOnly,
  optimize,
  ...(prefer ? { prefer } : {}),
  ...(optimizer ? { optimizer } : {}),
  ...(libraryLink ? { libraryLink } : {}),
  ...(packageLink ? { packageLink } : {}),
  target,
  ...(native
    ? {
        target: "linear" as const,
        environment: "wasi" as const,
        laneWidth: "open" as const,
        webgpu: nativeOptions.webgpu !== undefined,
      }
    : {}),
  ...(ir ? { ir } : {}),
  ...(experimentalDecorators ? { experimentalDecorators: true } : {}),
  ...(guardKeys ? { guardKeys: true } : {}),
  ...(freezeBuiltIns ? { freezeBuiltIns: true } : {}),
  ...(omitFunctionSource ? { omitFunctionSource } : {}),
  ...(hasQuickJs ? {} : { runtimeEvalProvider: false }),
  ...(directIntl ? { directIntl: true } : {}),
  ...(jsStringBuiltins ? { jsStringBuiltins } : {}),
  ...(hideTime ? { hideTime } : {}),
  ...(evaluateStart ? { evaluateStart } : {}),
  ...(besideLinear ? { besideLinear } : {}),
  ...(besideNative ? { besideNative } : {}),
  ...(threads ? { threads } : {}),
  // (#4035) Only forward a non-default policy so `--host-bridge auto` stays
  // byte-identical to not passing the flag at all.
  ...(hostBridge !== "auto" ? { hostBridge } : {}),
  ...(emulateNode ? { emulateNode: true } : {}),
  ...(emitPerformanceReport ? explainMode && { performanceReport: "unknowns" as const } : { performanceReport: false }),
  ...(checkTypes ? { checkTypes } : {}),
  ...(skipSemanticDiagnostics ? { skipSemanticDiagnostics: true } : {}),
  fileName: absInput,
  ...(Object.keys(defines).length > 0 ? { define: defines } : {}),
};

let announced = false;
// #2603 — auto-enable Node API emulation when the source imports a `node:`
// builtin (e.g. `import { readFile } from "node:fs"` / `require("node:path")`),
// unless the user made an explicit `--emulate`/`--no-emulate` choice. Emulation
// is type-level only (ambient Node globals); it never changes emitted wasm.
function optionsFor(source: string): CompileOptions {
  if (!emulateExplicit && !emulateNode && /['"]node:[A-Za-z0-9_./-]+['"]/.test(source)) {
    if (!announced) {
      announced = true;
      console.error("note: auto-enabled Node API emulation (found a `node:` import). Pass --emulate none to disable.");
    }
    return { ...compileOptions, emulateNode: true };
  }
  announced = false;
  return compileOptions;
}

if (reach) {
  const compileOptions = optionsFor(source);
  const { packageReach } = await import("./index.js");
  const { text, refusal } = runReach(reach, packageReach(absInput, compileOptions), compileOptions);
  if (text !== undefined) await print(text + "\n");
  if (refusal !== undefined) console.error(`error: ${refusal}`);
  if (refusal !== undefined || reach.action !== "check") process.exit(refusal === undefined ? 0 : 1);
}

// (#9263) A development build, whose size does not count, goes on finished libraries where nobody chose.
const isDevelopmentBuild = optimize === false || prefer === "quick-build";
const profileError = profileConflict(nativeOptions.profile, [programPath], !isDevelopmentBuild);
if (profileError) {
  console.error(`error: ${profileError}`);
  process.exit(1);
}
const usesLibraries = Boolean(
  libraryLink ? libraryLink !== "whole-program" : (cacheDirectory && isDevelopmentBuild) || packageLink === "static",
);
// (#10767) The linker adds the library's functions, which clang builds once for all programs. The linkers of other
// systems want also those names defined that only unused functions have.
// (#10862) An optimized program is slower that way, so only on request.
if (
  native &&
  usesLibraries &&
  (isDevelopmentBuild || libraryLink === "static") &&
  cacheDirectory &&
  process.platform === "linux"
) {
  const { keepsObjects } = await import("./native/clang.js");
  compileOptions.linksLibrary =
    !nativeOptions.webgpu && !nativeOptions.profile && nativeTrain === undefined && keepsObjects();
}
let buildStore: ReturnType<typeof import("./cli-build-store.js").openBuildStore> | undefined;
// The store does not track the optional tools used for WIT or component builds.
if (cacheDirectory && !component && !wit) {
  const { openBuildStore, prepareBuildStore } = await import("./cli-build-store.js");
  buildStore = optimizer
    ? openBuildStore(cacheDirectory, { usesLibraries, optimizer })
    : await prepareBuildStore(cacheDirectory, usesLibraries);
  useBuildStore(buildStore);
}

let functions: ReturnType<typeof batchFunctionStore> | undefined;
let installed = false;
async function installStores() {
  if (installed) return;
  if (watch) {
    const { watchFunctions } = await import("./ir/function-objects/previous-functions.js");
    watchFunctions(true);
  }
  if (cacheDirectory) {
    const { useFunctionStore } = await import("./ir/function-objects/function-stage.js");
    functions = batchFunctionStore(buildStore?.sibling("functions") ?? openFunctionStore(cacheDirectory));
    useFunctionStore(functions);
  }
  if (usesLibraries) {
    const { useLibraryStore } = await import("./ir-option/compiled-library-store.js");
    const directory = cacheDirectory ?? defaultCacheDirectory(dirname(absInput));
    useLibraryStore(openLibraryStore(directory));
    if (packageLink === "static") {
      const { usePartThreads } = await import("./ir-option/part-compile.js");
      const { openPartThreads } = await import("./cli-part-threads.js");
      usePartThreads(openPartThreads({ libraries: directory, functions: cacheDirectory }));
    }
  }
  installed = true;
}

// A watch process already keeps its own state between successful compiles.
const snapshots = !watch && buildStore ? new (await import("./cli/command-store.js")).CommandWrites() : undefined;

async function compileAndPublish(build: () => Promise<CompileResult>) {
  const driver =
    (native || besideNative) &&
    cacheDirectory &&
    !nativeOptions.webgpu &&
    !nativeOptions.profile &&
    !watOnly &&
    !explainMode
      ? inspectDriver(nativeOptions.cpu)
      : undefined;
  let published = false;
  try {
    const [result, answer] = await Promise.all([build(), driver]);
    if (!native) snapshots?.prepare(result.success);
    published = await publish(result, answer);
    return published;
  } finally {
    snapshots?.close(published);
  }
}

const { buildProject, buildResolvedProject } = await import("./ir-option/project-build.js");
if (watch) {
  const { watchProject } = await import("./cli/watch.js");
  await watchProject(absInput, optionsFor, async (project) =>
    compileAndPublish(() =>
      buildResolvedProject(project, async () => {
        await installStores();
        const { watchProgramGraph } = await import("./ir/prepared-program/watched-program.js");
        const { files, entry, resolutions } = project.program;
        const names = Object.keys(files);
        watchProgramGraph(names.length > 1 ? serialize([project.options, entry, names, resolutions]) : undefined);
      }),
    ),
  );
} else {
  if (!(await compileAndPublish(compileOnce))) process.exit(1);
  if (native || watOnly || explainMode !== undefined) process.exit(0);
}

function compileOnce() {
  return buildProject(
    absInput,
    optionsFor(source),
    async ({ files, entry, resolutions }, options) => {
      await installStores();
      if (!buildStore || !snapshots || options.environment !== "wasi") return;
      const names = Object.keys(files);
      const javascript = names.every((name) => /\.m?js$/.test(name));
      if (!javascript && options.target !== "linear") return;
      const key = serialize([options, entry, names, resolutions]);
      if (options.target === "linear") {
        const stages = buildStore.stages(
          absInput,
          key,
          snapshots,
          javascript && names.length === 1 ? files[entry] : undefined,
        );
        const { storeLinearCode } = await import("./backend/linear/previous-code.js");
        const closeLinear = storeLinearCode(stages.linear);
        snapshots.register(closeLinear);
        if (!javascript) return;
        const { storeCommandPasses } = await import("./compiler/command-pass-store.js");
        const { storeOptimization } = await import("./ir/prepared-program/optimization-store.js");
        // A proven output or comparison can carry one snapshot through
        // both lowering steps. Other edits keep the separate stores.
        snapshots.register(
          storeOptimization(stages.optimization, (combined) => {
            // Observe comparisons through lowering once. A second store would read every bound for its own key.
            if (combined) closeLinear();
            snapshots.register(storeCommandPasses(stages.passes, combined));
          }),
        );
      }
      if (names.length > 1) {
        const { storeCommandGraph } = await import("./ir-option/compile.js");
        snapshots.register(storeCommandGraph(key, buildStore.command(key, snapshots)));
      }
    },
    buildStore?.imports(absInput),
  );
}

/** Waits until a pipe has taken the whole text: `process.exit` drops the rest. A reader such as `head` may close it early. */
async function print(text: string): Promise<void> {
  process.stdout.on("error", () => process.exit(0));
  await new Promise<void>((done) => process.stdout.write(text, () => done()));
}

/** Builds the program for this machine from its module. */
async function writeProgram({ binary, nativeLibrary }: CompileResult, answer?: DriverAnswer): Promise<boolean> {
  const { buildCommand, buildTrainedExecutable } = await import("./native/build-executable.js");
  const { NativeBuildError } = await import("./native/clang.js");
  const { NativeUnsupportedError } = await import("./native/decode-module.js");
  try {
    const { preparedValidationEnabled } = await import("./shared/contracts/prepared-validation.js");
    const objects =
      buildStore?.sibling("native") ?? (cacheDirectory ? openCacheDirectory(cacheDirectory, "native") : undefined);
    const pending: Promise<NativeResult> = nativeTrain
      ? buildTrainedExecutable(binary, programPath, { cpu: nativeOptions.cpu, train: nativeTrain })
      : buildCommand(
          binary,
          programPath,
          {
            ...nativeOptions,
            optimize: !isDevelopmentBuild,
            objects: preparedValidationEnabled() ? undefined : objects,
            onLibrary: nativeLibrary,
          },
          answer,
        );
    // Launch independent object jobs before serializing compiler data. Always
    // settle the native driver, even when preparation unexpectedly throws.
    try {
      if (native) snapshots?.prepare(true);
    } catch (error) {
      await pending;
      throw error;
    }
    const { compiler, warnings } = await pending;
    if (warnings) await new Promise<void>((done) => process.stderr.write(warnings, () => done()));
    console.log(`${programPath}  (${statSync(programPath).size} bytes, built with ${compiler})`);
    return true;
  } catch (error) {
    if (!(error instanceof NativeBuildError || error instanceof NativeUnsupportedError)) throw error;
    const reason =
      error instanceof NativeUnsupportedError ? `native programs do not support ${error.message}` : error.message;
    console.error(`${absInput}: error: ${reason}`);
    return false;
  }
}

async function publish(result: CompileResult, answer?: DriverAnswer): Promise<boolean> {
  functions?.flush();
  /** The programs for linear memory and for this machine, if they were asked for. */
  const { linear, native: ownModule } = result;

  const printDiagnostic = (e: (typeof result.errors)[number]): void => {
    const severity = e.severity === "warning" ? "warning" : "error";
    // #1929 — prefer the diagnostic's own source file when present (multi-file
    // compiles report errors from imported files, not just the entry).
    const where = e.file === undefined ? absInput : sourceFilePath(e.file, absInput);
    console.error(`${where}:${e.line}:${e.column} - ${severity}: ${e.message}`);
  };

  for (const { success, errors } of [result, linear, ownModule].filter((one) => one !== undefined)) {
    if (success) continue;
    for (const e of errors) printDiagnostic(e);
    return false;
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

  // The warnings, e.g. that wasm-opt is not available. Error-severity entries were printed above.
  //
  // #2603 follow-up — collapse identical warning messages to a single line. A Node
  // global / builtin used N times (e.g. `process` without `--emulate node`)
  // otherwise prints N identical "Cannot find name 'X'" warnings. Dedupe by message
  // text (first-seen order preserved), appending a count when it repeated.
  const warnCounts = new Map<string, number>();
  for (const e of result.errors) {
    if (e.severity !== "warning") continue;
    warnCounts.set(e.message, (warnCounts.get(e.message) ?? 0) + 1);
  }
  for (const [msg, count] of warnCounts) {
    console.error(count > 1 ? `warning: ${msg} (${count}×)` : `warning: ${msg}`);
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
  // the FINAL artifact, after the optimizer.
  const { validateEmittedBinary } = await import("./optimize.js");
  const cliValidation = validateEmittedBinary(result.binary);
  if (!cliValidation.valid) {
    console.error(
      `${absInput}: error: emitted WebAssembly failed validation and was not written` +
        (cliValidation.detail ? ` — ${cliValidation.detail}` : ""),
    );
    return false;
  }

  let performance: PerformanceReport | undefined;
  try {
    performance = cliPerformanceReport(result, absInput, cpuProfile);
  } catch (error) {
    console.error(`Error: ${(error as Error).message}`);
    return false;
  }

  if (explainMode !== undefined) {
    const { formatCompileExplanation } = await import("./index.js");
    if (!result.explanation) {
      console.error(`${absInput}: error: compiler did not produce an explanation record`);
      return false;
    }
    await print(
      explainMode === "json"
        ? `${JSON.stringify({ ...result.explanation, performance }, null, 2)}\n`
        : formatCompileExplanation(result.explanation) +
            (performance ? `\n${formatPerformanceReport(performance)}` : ""),
    );
    return true;
  }

  if (watOnly) {
    await print(result.wat);
    return true;
  }

  mkdirSync(dir, { recursive: true });
  if (native) return writeProgram(result, answer);
  return writeWasm(result, performance, answer);
}

async function writeWasm(
  result: CompileResult,
  performance: PerformanceReport | undefined,
  answer?: DriverAnswer,
): Promise<boolean> {
  const { linear, native: ownModule } = result;
  const bytes = component ? result.component : result.binary;
  if (!bytes) {
    console.error("error: missing requested component");
    return false;
  }
  const files: { path: string; data: string | Uint8Array; label?: string }[] = [];
  function add(suffix: string, data: string | Uint8Array, label?: string, base = name) {
    files.push({ path: resolve(dir, base + suffix), data, label });
  }
  add(".wasm", bytes);
  if (result.componentJspi) add(".jspi.json", JSON.stringify(result.componentJspi, null, 2) + "\n", "");
  if (result.regExpModule) add(".regexp.wasm", result.regExpModule);
  if (result.libraryModule) {
    const { name: lib, binary } = result.libraryModule;
    add(".wasm", binary, `${binary.byteLength} bytes, the same for other programs`, lib);
  }
  if (wit && result.wit) add(".wit", result.wit);
  if (linear) {
    add(".linear.wasm", linear.binary);
    add(".linear.imports.js", linear.importsHelper);
  }
  if (result.wat) add(".wat", result.wat);
  if (emitDts && !component) add(".d.ts", result.dts);
  if (!component) add(".imports.js", result.importsHelper);
  if (performance) add(".performance.json", JSON.stringify(performance) + "\n", performanceSummary(performance));

  const conflict = profileConflict(
    nativeOptions.profile,
    files.map(({ path }) => path),
  );
  if (conflict) {
    console.error(`error: ${conflict}`);
    return false;
  }
  for (const { path, data, label } of files) {
    writeFileSync(path, data);
    const description = label ?? (typeof data === "string" ? `${data.length} chars` : `${data.byteLength} bytes`);
    console.log(description ? `${path}  (${description})` : path);
  }

  // Last, so that all other files are there if clang fails.
  if (ownModule && !(await writeProgram(ownModule, answer))) return false;

  // Post-compile run hint (#1590): every target is pure Wasm, runnable directly
  // under Wasmtime with the proposal flags this compiler emits — gc,
  // function-references, tail-call, exceptions (reference-types is on by
  // default). Do NOT recommend `-W all-proposals=y`: it also enables the
  // stack-switching proposal, which wasmtime 44/45 rejects at module load with
  // "the wasm_stack_switching feature is not supported on this compiler
  // configuration" and exits before running anything (#2511). Suppress with
  // --quiet for scripted use.
  const { libraryModule } = result;
  // Components expose their dependencies through WIT.
  const imported = component
    ? []
    : libraryModule
      ? result.imports
      : WebAssembly.Module.imports(new WebAssembly.Module(result.binary as BufferSource));
  const toProvide = imported
    .filter(({ module }) => module !== "wasi_snapshot_preview1")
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
  } else if (!quiet && (!component || target === "wasi") && !libraryModule) {
    console.log(`\nTo run: wasmtime -W gc=y,function-references=y,tail-call=y,exceptions=y ${files[0]!.path}`);
  }

  return true;
}
