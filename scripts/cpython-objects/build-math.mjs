// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Compile CPython's reductions, including the integer, extended and generic sumprod paths.
import { readFileSync } from "node:fs";
import { checkedSource, clang, common, generated, section } from "./standalone.mjs";

const [root, sdk, flag] = process.argv.slice(2);
const source = checkedSource(
  root,
  "Modules/mathmodule.c",
  "068bac82638280ab08f88ef6a9cbcd9b53e3cdbdab5f72d0e77e78456dea0413",
);
const part = (start, end) => section(source, start, end);
const body = [
  part("typedef struct{ double hi; double lo; } DoubleLength;", "/* Version of PyFloat_AsDouble()"),
  part("static double\nm_sinpi(", "/* IEEE 754-style remainder operation"),
  part("#define NUM_PARTIALS", "#undef NUM_PARTIALS"),
  part("static inline double\nvector_norm(", "/* pow can't use math_2"),
  part("static inline int\n_check_long_mult_overflow(long a, long b) {", "/*[clinic input]\nmath.prod"),
  part("static PyObject *\nmath_frexp_impl", "/*[clinic input]\nmath.ldexp"),
  part("static PyObject *\nmath_nextafter_impl", "static int\nmath_exec"),
  section(
    checkedSource(
      root,
      "Modules/_statisticsmodule.c",
      "28ee324a40fe7d3930f55f09e051ead4d7542fc6b8f8637bb35d7b815fa5aa9a",
    ),
    "static double\n_statistics__normal_dist_inv_cdf_impl",
    "static PyMethodDef statistics_methods",
  ),
].join("\n");
const bridge = readFileSync(new URL("math.c", import.meta.url), "utf8");
const binary = clang(
  sdk,
  bridge.replace('#include "math-body.h"', () => body),
  ...common,
  "-nostartfiles",
  "-Wl,--no-entry,--strip-all",
  "-x",
  "c",
  "-",
  "-o",
  "-",
);
const imports = WebAssembly.Module.imports(new WebAssembly.Module(binary));
if (
  imports.some((i) => i.module !== "python" || i.kind !== "function") ||
  imports
    .map((i) => i.name)
    .sort()
    .join() !== "add,box,kind,multiply,number,pull,release"
)
  throw Error("Unexpected math imports: " + JSON.stringify(imports));
generated("math", binary, flag);
