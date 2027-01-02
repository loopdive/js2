// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { compileSourceProgram } from "../../src/compiler/source-program.ts";
import { emitBinary } from "../../src/emit/binary.ts";
import { programOf } from "../../packages/frontend-python/src/program.ts";
import { statisticsBinding } from "./statistics.mjs";
import { parsePython } from "../../packages/frontend-python/src/parser.ts";
import { pythonLibraryMain } from "../../src/native/python-library-c.ts";
import { connectHosts, openModule } from "../../src/runtime/platform/host-functions.ts";
import { pythonLibrary } from "../../packages/frontend-python/src/generated/python-library.ts";

// The source of all seven functions comes from CPython. Only the ABI lives here.
const shapes = {
  rgb_to_yiq: "triple",
  yiq_to_rgb: "triple",
  rgb_to_hls: "triple",
  hls_to_rgb: "triple",
  _v: "float",
  rgb_to_hsv: "triple",
  hsv_to_rgb: "triple",
};

// A single invocation computes all three components. The caller reads both
// remaining slots before handing control back to Python.
const slots = `import colorsys
_y = 0.0
_z = 0.0

def take_y() -> float:
    return _y

def take_z() -> float:
    return _z
`;

function adapter({ name, result }) {
  const start = `def call_${name}(a: float, b: float, c: float) -> float:\n`;
  const call = `colorsys.${name}(a, b, c)`;
  if (result === "float") return start + `    return ${call}\n`;
  // hsv_to_rgb ends with six returns for i % 6. The typed frontend also
  // accounts for the implicit None after the last if.
  const narrow = name === "hsv_to_rgb" ? '    if answer is None:\n        raise TypeError("expected a triple")\n' : "";
  return (
    start +
    `    global _y, _z
    answer = ${call}
${narrow}    x, _y, _z = answer
    return x
`
  );
}

function colorsysBinding() {
  const text = pythonLibrary("colorsys");
  const statements = parsePython(text);
  const first = statements.findIndex((s) => s.kind === "function");
  const methods = statements.slice(first).map((def) => {
    if (
      def.kind !== "function" ||
      !Object.hasOwn(shapes, def.name) ||
      def.parameters.some((p) => p.only || p.standard || p.rest)
    )
      throw new Error("Unsupported colorsys declaration");
    return { name: def.name, parameters: def.parameters.map((p) => p.name), result: shapes[def.name] };
  });
  if (methods.length !== Object.keys(shapes).length) throw new Error("Incomplete colorsys interface");
  const prelude = text
    .split("\n")
    .slice(0, statements[first].position.line - 1)
    .join("\n");
  const source = slots + methods.map(adapter).join("\n");
  return { statements: parsePython(source), library: { name: "colorsys", prelude, methods } };
}

export function compileNativeLibraries(statistics) {
  const bindings = [colorsysBinding()];
  if (statistics !== undefined) bindings.push(statisticsBinding(statistics));
  const file = "cpython-bindings.py";
  const { input } = programOf(
    bindings.flatMap((b) => b.statements),
    file,
    {
      exports: (name) => name.startsWith("call_") || name.startsWith("take_"),
    },
  );
  const module = openModule(compileSourceProgram(input, file, "linear"));
  // Keep the frontend's domain checks. Use CPython's system log for this
  // native link only, since a one-bit difference can change tail quantiles.
  if (statistics !== undefined) connectHosts(module, [{ name: "Math_log", from: "libm", host: "log" }]);
  const binary = emitBinary(module);
  const libraries = bindings.map((b) => b.library);
  return { binary, main: pythonLibraryMain(binary, libraries), aot: libraries.map((l) => l.name) };
}
