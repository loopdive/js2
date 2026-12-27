// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9491) Compile a Python file and run it: `pnpm run python <file.py> [--backend linear | --typed] [--out <file.wasm>]`.
 * A value without a known type is an object of CPython; `--typed` refuses it.
 * With `--evaluate` it needs no types and can import `torch`, files beside it (#9550) and the Python packages that
 * `--packages <folder>` holds, such as `.venv/lib/python3.13/site-packages` (#10094). `--host-kernels` leaves the heavy
 * calculations to a host such as `examples/python-wasmtime-host/` (#9920). `--native <program>` writes a program for this
 * machine (#9928), which does those with the PyTorch of the interpreter that `--native-torch` names.
 * A program that js2 cannot compile runs in CPython's interpreter, and the command says so. `--no-interpreter`,
 * `--typed` and `--native` refuse it instead. `--store <folder>` keeps the loaded packages for the next time (#10103).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { brotliDecompressSync } from "node:zlib";
import type { InstalledFiles } from "../src/compiler/python-interpreter/packages.js";
import {
  interpretedPython,
  interpreterReport,
  type PackageStore,
  type PythonInterpreter,
} from "../src/compiler/python-interpreter/program.js";
import { moduleFinder } from "../src/compiler/python-files.js";
import { compileEvaluatedPython, compilePython, runPython } from "../src/compiler/python-program.js";
import { PythonCompileError } from "../src/frontend/python/diagnostics.js";
import { IntegerLibrary, ObjectLibrary } from "../src/frontend/python/objects/library.js";
import { buildExecutable } from "../src/native/build-executable.js";
import { PYTHON_MAIN } from "../src/native/python-c.js";
import { withTorch } from "./native-torch/library.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    backend: { type: "string" },
    evaluate: { type: "boolean" },
    "host-kernels": { type: "boolean" },
    native: { type: "string" },
    "native-torch": { type: "string" },
    "no-interpreter": { type: "boolean" },
    out: { type: "string" },
    packages: { type: "string", multiple: true, default: [] },
    store: { type: "string" },
    typed: { type: "boolean" },
  },
});
const { evaluate, native, out, packages, store, typed, "native-torch": torch } = values;
const hostKernels = values["host-kernels"] || torch !== undefined;
const backend = values.backend ?? (native ? "linear" : "wasmgc");
const withoutInterpreter = values["no-interpreter"] || typed || native !== undefined;
const [file] = positionals;
const isBackend = backend === "linear" || (backend === "wasmgc" && !native);
if (!file || !isBackend || (hostKernels && !(evaluate && (torch ? native : out && !native)))) {
  console.error(
    "usage: run-python.mts <file.py> [--evaluate | --typed | --no-interpreter] [--backend wasmgc|linear] [--out <file.wasm>]\n" +
      "       run-python.mts <file.py> --evaluate --host-kernels --out <file.wasm>\n" +
      "       run-python.mts <file.py> --native <program> [--evaluate [--native-torch <python>]]\n" +
      "       with --evaluate or the interpreter: [--packages <folder>], any number of times; [--store <folder>]",
  );
  process.exit(2);
}

/** Beside the program, or in a folder that `pip install --target` or a virtual environment has the packages in. */
const moduleOf = moduleFinder(
  [dirname(file), ...packages].map((folder) => `${folder}/`),
  (path) => (existsSync(path) ? readFileSync(path, "utf8") : undefined),
  existsSync,
);

const partOfPython = (name: string): Uint8Array =>
  readFileSync(new URL(`../third_party/cpython/${name}`, import.meta.url));
const library = (): ObjectLibrary =>
  new ObjectLibrary(partOfPython("objects.wasm"), new IntegerLibrary(partOfPython("integers.wasm")));

/** The files of a folder by their path in it, without other projects and caches. */
function filesIn(folder: string, prefix = ""): [string, () => Uint8Array][] {
  return readdirSync(folder, { withFileTypes: true })
    .filter(({ name }) => !/^(?:\..*|node_modules|__pycache__)$/.test(name))
    .flatMap((entry) => {
      const path = join(folder, entry.name);
      return entry.isDirectory()
        ? filesIn(path, `${prefix}${entry.name}/`)
        : [[prefix + entry.name, () => new Uint8Array(readFileSync(path))]];
    });
}

/** As Python does, the first of several folders that has a file wins. */
const filesOf = (folders: readonly string[]): InstalledFiles =>
  new Map(folders.toReversed().flatMap((folder) => filesIn(folder)));

function interpreter(): PythonInterpreter {
  return {
    module: new Uint8Array(partOfPython("interpreter.wasm")),
    library: JSON.parse(brotliDecompressSync(partOfPython("interpreter-library.json.br")).toString()),
  };
}

function storeIn(folder: string): PackageStore {
  mkdirSync(folder, { recursive: true });
  const pathOf = (key: string): string => join(folder, `${key}.wasm`);
  return {
    get: (key) => (existsSync(pathOf(key)) ? new Uint8Array(readFileSync(pathOf(key))) : undefined),
    set: (key, module) => writeFileSync(pathOf(key), module),
  };
}

const text = readFileSync(file, "utf8");

const compiled = (): Uint8Array =>
  evaluate
    ? compileEvaluatedPython({ name: file, text }, moduleOf, { hostKernels, backend })
    : compilePython(text, { backend, fileName: file, objects: typed || backend === "linear" ? undefined : library() });

async function interpreted(refusal: PythonCompileError): Promise<Uint8Array> {
  const input = { main: { name: file!, text }, beside: filesOf([dirname(file!)]), installed: filesOf(packages) };
  const program = await interpretedPython(input, interpreter(), store === undefined ? undefined : storeIn(store));
  console.error(interpreterReport(file!, refusal, program));
  return program.binary;
}

async function moduleOfProgram(): Promise<Uint8Array> {
  try {
    return compiled();
  } catch (error) {
    if (!(error instanceof PythonCompileError) || withoutInterpreter) throw error;
    return interpreted(error);
  }
}

try {
  const module = await moduleOfProgram();
  if (out) writeFileSync(out, module);
  if (native && torch) withTorch(torch, (linked) => buildExecutable(module, native, { library: linked }, PYTHON_MAIN));
  else if (native) buildExecutable(module, native, {}, PYTHON_MAIN);
  else if (!hostKernels) {
    const { output, error, errorOutput } = await runPython(module);
    process.stdout.write(output);
    if (errorOutput) process.stderr.write(errorOutput);
    if (error !== undefined) {
      if (!errorOutput?.includes(error)) console.error(error);
      process.exitCode = 1;
    }
  }
} catch (error) {
  if (!(error instanceof PythonCompileError)) throw error;
  console.error(`${file}: ${error.message}`);
  process.exitCode = 1;
}
