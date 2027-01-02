// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Link against a completed out-of-tree CPython build. Keep the
// executable beside pybuilddir.txt so CPython finds its native modules.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildExecutable } from "../../src/native/build-executable.ts";
import { pythonLibrary } from "../../packages/frontend-python/src/generated/python-library.ts";
import { compileNativeLibraries } from "./library.mjs";

if (process.argv.length !== 4 || !["darwin", "linux"].includes(process.platform))
  throw new Error("Usage on macOS or Linux: node --import tsx scripts/cpython-native64/build.mjs <source> <build>");
const [source, build] = process.argv.slice(2).map((p) => resolve(p));
if (readFileSync(join(source, "Lib/colorsys.py"), "utf8") !== pythonLibrary("colorsys"))
  throw new Error("Source tree and js2 have different copies of colorsys.py");
// CPython's macOS tooling recognizes a static interpreter by the python prefix.
const output = join(build, "python3.14-js2");
const config = readFileSync(join(build, "pyconfig.h"), "utf8");
const freeThreaded = /^#define Py_GIL_DISABLED 1$/m.test(config);
const debug = /^#define Py_DEBUG 1$/m.test(config);
const abi = (freeThreaded ? "t" : "") + (debug ? "d" : "");
const shared = process.platform === "linux" && /^#define Py_ENABLE_SHARED 1$/m.test(config);
const library = join(build, `libpython3.14${abi}`);
// Shared extensions resolve CPython symbols from the executable, including
// objects in the static archive that the interpreter never calls directly.
const archive = library + ".a";
const runtime = shared
  ? [library + ".so", "-Wl,-rpath,$ORIGIN"]
  : process.platform === "darwin"
    ? [
        "-Xlinker",
        "-force_load",
        "-Xlinker",
        archive,
        "-ldl",
        "-framework",
        "CoreFoundation",
        "-Wl,-stack_size,1000000",
      ]
    : ["-Wl,--export-dynamic", "-Wl,--whole-archive", archive, "-Wl,--no-whole-archive", "-pthread", "-ldl", "-lutil"];
// GDB walks up to main. Tail-calling Py_BytesMain would remove that frame
// and leave the debugger walking stripped ELF startup code instead.
if (debug && shared) runtime.push("-fno-optimize-sibling-calls", "-Wl,--export-dynamic-symbol=main");
const link = [`-I${build}`, `-I${join(source, "Include")}`, ...runtime];
const statistics = process.env.CPYTHON_STATISTICS ?? "c";
if (!["c", "python"].includes(statistics)) throw new Error("CPYTHON_STATISTICS must be c or python");
const { binary, main, aot } = compileNativeLibraries(
  statistics === "python" ? readFileSync(join(source, "Lib/statistics.py"), "utf8") : undefined,
);
const { compiler } = buildExecutable(binary, output, { optimize: true, library: { module: "libm", link } }, main);
console.log(JSON.stringify({ output, compiler, optimization: "-O3", freeThreaded, debug, shared, aot }));
