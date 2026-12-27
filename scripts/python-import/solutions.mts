// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The other ways to run the Python file of /demos/python-import/ in WebAssembly (#10039), made in an ignored folder.
 * Needs `uv` and `cargo`; the first run compiles RustPython and Waspy, which takes some ten minutes.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type BuildFile, scratchFolder, sizeOf } from "../lib/demo-figures.mts";

const VERSIONS = {
  pyodide: "314.0.8",
  micropython: "1.29.0-6",
  componentize: "0.26.0",
  jco: "1.44.0",
  preview2Shim: "0.32.4",
  py2wasm: "2.6.3",
  rustpython: "0.6.0",
  waspy: "1.0.0",
};
/** What a page loads of Pyodide before Python runs. */
const PYODIDE_FILES = ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"];
/** RustPython without what WASI has no counterpart for, such as threads and sockets. */
const RUSTPYTHON_FEATURES = "stdlib,importlib,stdio,encodings,freeze-stdlib,host_env";
const WIT = "package demo:python;\nworld bench { export measure: func(rounds: s32) -> f64; }\n";

/** Where measure.mjs finds them. */
export const SOLUTIONS = scratchFolder("python-solutions");

const run = (folder: string, command: string, ...args: readonly string[]) =>
  execFileSync(command, args, { cwd: folder, stdio: ["ignore", "ignore", "inherit"] });

function folderOf(name: string): string {
  const folder = join(SOLUTIONS, name);
  mkdirSync(folder, { recursive: true });
  return folder;
}

/** The unpacked npm package. */
function npmPackage(name: string, id: string, version: string): string {
  const folder = folderOf(name);
  const archive = `${id.replace("@", "").replace("/", "-")}-${version}.tgz`;
  if (!existsSync(join(folder, archive))) {
    run(folder, "npm", "pack", `${id}@${version}`);
    run(folder, "tar", "xzf", archive);
  }
  return join(folder, "package");
}

/** The folder of what `cargo install` makes of the crate. */
function crate(name: string, version: string, ...options: readonly string[]): string {
  const folder = folderOf(name);
  run(folder, "cargo", "install", name, "--version", version, "--locked", "--root", folder, ...options);
  return join(folder, "bin");
}

const filesOf = (folder: string, files: readonly string[]): { files: BuildFile[] } => ({
  files: files.map((file) => sizeOf(file, readFileSync(join(folder, file)))),
});

function componentize(program: string) {
  const folder = folderOf("componentize");
  writeFileSync(join(folder, "bench.wit"), WIT);
  writeFileSync(join(folder, "app.py"), program);
  const tool = `componentize-py@${VERSIONS.componentize}`;
  run(folder, "uvx", tool, "-d", "bench.wit", "-w", "bench", "componentize", "app", "-o", "app.wasm");
  run(folder, "npx", "--yes", `@bytecodealliance/jco@${VERSIONS.jco}`, "transpile", "app.wasm", "-o", "out");
  writeFileSync(join(folder, "package.json"), '{ "type": "module" }\n');
  run(folder, "npm", "install", "--no-save", `@bytecodealliance/preview2-shim@${VERSIONS.preview2Shim}`);
  return filesOf(folder, ["app.wasm"]);
}

function py2wasm() {
  const folder = folderOf("py2wasm");
  const tool = ["--python", "3.11", "--with", "patchelf", `py2wasm@${VERSIONS.py2wasm}`];
  run(folder, "uvx", ...tool, join(SOLUTIONS, "whole.py"), "-o", "whole.wasm");
  return filesOf(folder, ["whole.wasm"]);
}

function waspy(program: string) {
  const bin = crate("waspy", VERSIONS.waspy);
  const folder = folderOf("waspy");
  writeFileSync(join(folder, "program.py"), program);
  run(folder, join(bin, "waspy"), "build", "program.py", "-o", "program.wasm");
  return filesOf(folder, ["program.wasm"]);
}

/** `measured` is readings.py with `measure`, and `annotated` the same with types. The answer: the files of each solution. */
export function makeSolutions(measured: string, annotated: string): Record<string, { files: BuildFile[] }> {
  const withPart = (part: string) => measured + readFileSync(join(import.meta.dirname, part), "utf8");
  writeFileSync(join(SOLUTIONS, "measured.py"), measured);
  writeFileSync(join(SOLUTIONS, "whole.py"), withPart("itself.py"));
  const features = ["--no-default-features", "--features", RUSTPYTHON_FEATURES, "--target", "wasm32-wasip1"];
  const micropython = "@micropython/micropython-webassembly-pyscript";
  return {
    waspy: waspy(annotated),
    py2wasm: py2wasm(),
    pyodide: filesOf(npmPackage("pyodide", "pyodide", VERSIONS.pyodide), PYODIDE_FILES),
    componentize: componentize(withPart("component.py")),
    rustpython: filesOf(crate("rustpython", VERSIONS.rustpython, ...features), ["rustpython.wasm"]),
    micropython: filesOf(npmPackage("micropython", micropython, VERSIONS.micropython), [
      "micropython.mjs",
      "micropython.wasm",
    ]),
  };
}
