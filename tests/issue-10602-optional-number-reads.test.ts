// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { returnNumberCarriers } from "../src/runtime/wasmgc/values/number-bodies.js";
import { UNDEF_F64_BITS } from "../src/shared/contracts/f64-value-markers.js";
import { emitGc, neutralModule } from "./helpers/neutral-programs.js";
import { runWasiModule } from "./helpers/wasi-command.js";
import { watFunction } from "./helpers/wat-functions.js";

const source = `
function read(a, i) { return a[i | 0]; }
function check(x) {
  const values = [x, 0, -0, -1, 1073741823, -1073741824, 1073741824, -1073741825, 1.5, NaN, Infinity, -Infinity, , 7];
  const bytes = new Uint8Array([0, 1, 255]);
  for (let i = -1; i <= values.length; i++) {
    if (!Object.is(read(values, i), values[i])) return -100 + i;
    if (!Object.is(read(bytes, i), bytes[i])) return -200 + i;
  }
  return read(values, 0);
}
console.log(check(+process.argv[2]));`;

it.each(["wasmgc", "linear"] as const)(
  "returns small integers and preserves missing elements on %s",
  async (backend) => {
    const { wat, binary, errors } = await compile(source, {
      target: backend === "wasmgc" ? "wasi" : "linear",
      environment: "wasi",
      ir: true,
      fileName: "input.js",
      emitWat: backend === "wasmgc",
    });
    expect(errors.filter((e) => e.severity === "error")).toEqual([]);
    expect(await runWasiModule(binary, { args: ["program", "42"] })).toEqual({ out: "42\n", err: "", status: 0 });
    if (backend === "wasmgc") {
      const body = watFunction(wat, "read");
      expect(body).toMatch(/i31\.get_s\s+f64\.convert_i32_s\s+return/);
      expect(body).toMatch(/struct\.get \d+ 0\s+f64\.const -0\.0\s+f64\.add\s+return/);
    }
  },
);

it.each(["plain", "quiet"] as const)("leaves boxed undefined for the original %s read", (mode) => {
  const mod = neutralModule();
  const f64 = { kind: "f64" } as const;
  mod.types.push(
    { kind: "struct", name: "Number", fields: [{ name: "value", type: f64, mutable: false }] },
    { kind: "func", params: [{ kind: "i64" }], results: [f64] },
  );
  mod.functions.push({
    name: "read",
    typeIdx: 1,
    exported: true,
    locals: [{ name: "box", type: { kind: "anyref" } }],
    body: [
      { op: "local.get", index: 0 },
      { op: "f64.reinterpret_i64" },
      { op: "record.new", type: 0 },
      { op: "local.set", index: 1 },
      ...returnNumberCarriers(0, () => [{ op: "local.get", index: 1 }], mode),
      { op: "f64.const", value: 42 },
    ],
  });
  mod.exports.push({ name: "read", desc: { kind: "func", index: 0 } });
  const wasm = new WebAssembly.Module(Uint8Array.from(emitGc(mod)));
  const read = new WebAssembly.Instance(wasm).exports.read as (bits: bigint) => number;
  expect(read(UNDEF_F64_BITS)).toBe(42);
  expect(read(UNDEF_F64_BITS + 1n)).toBeNaN();
  expect(read(0x8000000000000000n)).toBe(-0);
});
