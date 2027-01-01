// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Compile the elementary operations without Python objects or interpreter state.
import { execFileSync } from "node:child_process";
import { checkedSource, section, common, clang, compile, generated } from "./standalone.mjs";
import { tsImport } from "tsx/esm/api";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [root, sdk, flag] = process.argv.slice(2);
if (!root || !sdk) throw Error("Expected CPython 3.14.6 source and WASI SDK 29 directories");

const operations = section(
  checkedSource(root, "Objects/complexobject.c", "a28785422e3efc27b12a2c891426b684a07ef6e42b5fea49580017e09446275a"),
  "static Py_complex c_1",
  "static PyObject *",
);
const range = section(
  checkedSource(
    root,
    "Include/internal/pycore_pymath.h",
    "609b47196df6f5204d9b1a82f813035e96b17356460c775084f341e8ab3c904d",
  ),
  "static inline void _Py_ADJUST_ERANGE2",
  "//--- HAVE_PY_SET",
);
const bridge = readFileSync(new URL("complex.c", import.meta.url), "utf8");
const input = bridge.replace('#include "arithmetic.h"', () => range + operations);
const binary = compile(sdk, input);
// Retain relocations for the same C operations in standalone programs.
const { Reached } = await tsImport("../compiled-functions.mts", import.meta.url);
function runtime(dir) {
  const object = join(dir, "complex.o"),
    linked = join(dir, "runtime.o");
  clang(sdk, input, ...common, "-DJS2_RUNTIME", "-x", "c", "-c", "-", "-o", object);
  const libs = ["-print-file-name=libc.a", "-print-libgcc-file-name"].map((q) =>
    clang(sdk, input, q).toString().trim(),
  );
  execFileSync(join(sdk, "bin/wasm-ld"), ["-r", "--strip-debug", object, ...libs, "-o", linked]);
  const reached = Reached.read("complex", readFileSync(linked));
  for (const name of ["add", "sub", "mul", "div", "pow", "abs", "real", "imag"]) reached.function("complex_" + name);
  return { functions: reached.functions, data: reached.data };
}
const dir = mkdtempSync(join(tmpdir(), "cpython-complex-"));
let linked;
try {
  linked = runtime(dir);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
generated("complex", binary, flag, { linked });
