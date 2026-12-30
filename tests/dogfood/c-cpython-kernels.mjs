// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// WASI_SDK_PATH=/path/to/wasi-sdk node tests/dogfood/c-cpython-kernels.mjs /path/to/Python-3.13.18
// Compare two unmodified C helpers, with a flag in place of the CPython exception state.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WASI } from "node:wasi";

const root = process.argv[2];
if (!root) throw new Error("Pass the directory of the CPython 3.13.18 source release");
assert.match(readFileSync(join(root, "Include/patchlevel.h"), "utf8"), /^#define PY_VERSION\s+"3\.13\.18"$/m);
function helper(file, signature) {
  const full = readFileSync(join(root, "Modules", file), "utf8");
  const start = full.indexOf(signature);
  const end = full.indexOf("\n}", start);
  assert(start >= 0 && end > start, "missing helper in " + file);
  return full.slice(start, end + 2);
}

// The first argument is unused. Exercise the central interval, both tails and invalid probabilities.
const cases = [
  ["math_isclose_impl(0,1,1,1e-9,0)", 1],
  ["math_isclose_impl(0,1,1.1,1e-9,0)", 0],
  ["math_isclose_impl(0,INFINITY,0,1e-9,0)", 0],
  ["math_isclose_impl(0,1,2,-1,0)", -1, 1],
  ["math_isclose_impl(0,1,2,0,1)", 1],
  ["_statistics__normal_dist_inv_cdf_impl(0,0.5,0,1)", 0],
  ["_statistics__normal_dist_inv_cdf_impl(0,0.975,0,1)", 1.9599639845400536],
  ["_statistics__normal_dist_inv_cdf_impl(0,1e-15,0,1)", -7.941345326170995],
  ["_statistics__normal_dist_inv_cdf_impl(0,0,0,1)", -1, 1],
  ["_statistics__normal_dist_inv_cdf_impl(0,1,0,1)", -1, 1],
];
const checks = cases.map(
  ([call, expected, failed = 0], i) =>
    "  failed=0; if (!(fabs(" +
    call +
    " - (" +
    expected +
    ")) <= 1e-14) || failed != " +
    failed +
    ") return " +
    (i + 1) +
    ";",
);
const directory = mkdtempSync(join(tmpdir(), "js2-cpython-"));
const source = join(directory, "kernels.c");
const script = fileURLToPath(new URL("../../scripts/run-c.mts", import.meta.url));
try {
  writeFileSync(
    source,
    [
      "#include <math.h>",
      "typedef void PyObject;",
      "#define Py_IS_INFINITY(x) isinf(x)",
      "static int failed = 0;",
      "#define PyErr_SetString(t,msg) (failed=1)",
      helper("mathmodule.c", "static int\nmath_isclose_impl("),
      helper("_statisticsmodule.c", "static double\n_statistics__normal_dist_inv_cdf_impl("),
      "int main(void) {",
      ...checks,
      "  return 0;\n}",
    ].join("\n"),
  );

  for (const compiler of ["js2", "clang"]) {
    const wasm = join(directory, compiler + ".wasm");
    const native = join(directory, compiler + (process.platform === "win32" ? ".exe" : ""));
    execFileSync(
      process.execPath,
      ["--import", "tsx", script, source, "--compiler", compiler, "--out", wasm, "--native", native],
      { stdio: "inherit" },
    );
    const wasi = new WASI({ version: "preview1", returnOnExit: true });
    const { instance } = await WebAssembly.instantiate(readFileSync(wasm), wasi.getImportObject());
    const status = wasi.start(instance);
    assert.equal(status, 0, compiler + " Wasm failed case " + status);
    execFileSync(native);
    console.log(compiler + " passed " + checks.length + " cases on Wasm and native");
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
