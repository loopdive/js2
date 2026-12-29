// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// node --import tsx benchmarks/js-host-strings.mjs
// Add --intl to compare the compiled host imports with the internal library, including module sizes.
// Measure the existing page protocol and an isolated direct Wasm import.
// The direct probe keeps strings on the JS side, so it is only a best case.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import wabt from "wabt";
import { buildCompiledImports, instantiateWasm, wrapCompiledExports } from "../src/runtime.ts";

const cases = {
  test: ["const f=/^[a-z]+-[0-9]+$/;", ["artikel-123", "bad xyz"], "f.test(a)", "x?1:0"],
  email: [
    "const f=/^[a-z0-9._%+-]+@[a-z0-9.-]+[.][a-z]{2,}$/;",
    ["nora+news@example.org", "nora@example."],
    "f.test(a)",
    "x?1:0",
  ],
  number: ['const f=new Intl.NumberFormat("de-DE");', "123456.78+i", "f.format(a)", "x.length"],
  date: [
    'const f=new Intl.DateTimeFormat("de-DE",{timeZone:"UTC",year:"numeric",month:"2-digit",day:"2-digit"});',
    "1704067200000+i*86400000",
    "f.format(a)",
    "x.length",
  ],
  collator: ['const f=new Intl.Collator("de-DE");', ["Öl", "Äpfel"], 'f.compare(a,"Brot")', "x<0?1:0"],
};
const n = 100;
const median = (xs) => xs.sort((a, b) => a - b)[xs.length >> 1];
function program(name, page, js = false) {
  const [setup, inputs, expr, result] = cases[name];
  const arg = Array.isArray(inputs) ? `i%2?${JSON.stringify(inputs[0])}:${JSON.stringify(inputs[1])}` : inputs;
  // A test double supplies one ordinary host method via pageGlobals. No database is opened.
  const call = page ? "indexedDB.open(a)" : expr;
  return `${page ? "" : setup}
    ${js ? "" : "export "}function run(n${js ? "" : ":number"})${js ? "" : ":number"}{
      let total=0;
      for(let i=0;i<n;++i){const a=${arg};const x=${call};total+=(${result});}
      return total;
    }
    ${js ? "" : "export "}function one(i${js ? "" : ":number"}){const a=${arg};return ${call};}
    ${js ? "return {run,one};" : ""}`;
}

const intl = process.argv[2] === "--intl";
async function build(name) {
  const { compile } = await import("../src/index.ts");
  const lanes = {};
  for (const target of ["standalone", "linear"])
    for (const alternate of [false, true]) {
      const page = alternate && !intl;
      const directIntl = alternate && intl;
      const r = await compile(program(name, page), {
        target,
        fileName: "cost.ts",
        ir: true,
        jsStringBuiltins: true,
        directIntl,
        platform: "web",
        optimize: 3,
      });
      assert.ok(r.success, JSON.stringify(r.errors));
      const { imports, adapterManifest, exportSignatures } = r;
      const key = target + (directIntl ? "Direct" : page ? "Page" : "Internal");
      if (intl) {
        const env = WebAssembly.Module.imports(new WebAssembly.Module(r.binary)).filter((i) => i.module === "env");
        assert.equal(env.filter((i) => i.name.startsWith("Intl_")).length, directIntl ? 2 : 0, key);
        assert.ok(!env.some((i) => i.name.startsWith("__page")));
        console.log(name, key, "Wasm bytes", r.binary.length, "gzip", gzipSync(r.binary).length);
      }
      lanes[key] = {
        success: true,
        imports,
        adapterManifest,
        exportSignatures,
        bytes: Buffer.from(r.binary).toString("base64"),
      };
    }
  return lanes;
}

async function direct(name, host) {
  const toolkit = await wabt();
  const inputs = cases[name][1];
  const strings = Array.isArray(inputs);
  const arg = strings ? "externref" : "f64",
    ret = strings ? "i32" : "externref";
  const input = strings
    ? "(if (result externref) (i32.and (local.get $i) (i32.const 1)) (then (local.get 1)) (else (local.get 2)))"
    : name === "date"
      ? "(f64.add (f64.const 1704067200000) (f64.mul (f64.const 86400000) (f64.convert_i32_u (local.get $i))))"
      : "(f64.add (f64.const 123456.78) (f64.convert_i32_u (local.get $i)))";
  const expr = `(call $host ${input})`;
  const calc = !strings ? `(call $len ${expr})` : name === "collator" ? `(i32.lt_s ${expr} (i32.const 0))` : expr;
  const wat = `(module
    (import "env" "host" (func $host (param ${arg}) (result ${ret})))
    (import "wasm:js-string" "length" (func $len (param externref) (result i32)))
    (func (export "run") (param i32 externref externref) (result i32) (local $i i32) (local $sum i32)
      (loop $again (local.set $sum (i32.add (local.get $sum) ${calc}))
        (br_if $again (i32.lt_u (local.tee $i (i32.add (local.get $i) (i32.const 1))) (local.get 0))))
      (local.get $sum)))`;
  const binary = toolkit.parseWat("direct.wat", wat).toBinary({}).buffer;
  const { instance } = await instantiateWasm(binary, { host });
  return (count) => instance.exports.run(count, inputs[0], inputs[1]);
}

async function measure(name, modules) {
  const [setup, , expr] = cases[name];
  const host = Function(setup + "return a=>" + expr)();
  const js = Function(program(name, false, true))();
  const lanes = { js: js.run };
  if (!modules.standaloneDirect) lanes.direct = await direct(name, host);
  for (const [key, r] of Object.entries(modules)) {
    const h = buildCompiledImports(
      r,
      { dateNow: Date.now },
      { pageAccess: "trusted", pageGlobals: { indexedDB: { open: host } } },
    );
    const { instance } = await instantiateWasm(Buffer.from(r.bytes, "base64"), h.env);
    h.setInstance(instance);
    const api = wrapCompiledExports(r, instance);
    for (let i = 0; i < n; i++) {
      const expected = js.one(i);
      const actual = api.one(i);
      // An inferred boolean can cross the raw Wasm export as an i32.
      assert.equal(
        actual,
        typeof expected === "boolean" && typeof actual === "number" ? +expected : expected,
        key + " " + name + " " + i,
      );
    }
    lanes[key] = instance.exports.run;
  }
  const times = {},
    rows = Object.entries(lanes),
    check = js.run(n);
  for (let round = 0; round < 27; round++) {
    rows.push(rows.shift());
    for (const [key, fn] of rows) {
      const reps = key === "js" || key === "direct" ? 100 : key.endsWith("Direct") ? 30 : 5;
      let sum = 0;
      const start = performance.now();
      for (let i = 0; i < reps; i++) sum += fn(n);
      const elapsed = performance.now() - start;
      assert.equal(sum, check * reps, key);
      if (round >= 8) (times[key] ??= []).push((elapsed * 1e6) / (n * reps));
    }
  }
  return Object.fromEntries(Object.entries(times).map(([k, a]) => [k, median(a)]));
}

// Include the internal copy in both directions. Report microseconds per wrapped call.
async function roundtrip() {
  const { compile } = await import("../src/index.ts");
  const source = 'export function append(s:string):string{return s+"!"}';
  console.log(process.version, "target, jsStringBuiltins, UTF-16 units, median µs/call");
  for (const target of ["standalone", "linear"]) {
    const lanes = [];
    for (const jsStringBuiltins of [false, true]) {
      const result = await compile(source, { fileName: "strings.ts", target, jsStringBuiltins, ir: true, optimize: 3 });
      assert.ok(result.success, JSON.stringify(result.errors));
      const host = buildCompiledImports(result);
      const { instance } = await instantiateWasm(result.binary, host.env);
      host.setInstance(instance);
      lanes.push({ jsStringBuiltins, api: wrapCompiledExports(result, instance) });
    }
    for (const [size, reps] of [
      [16, 4096],
      [1024, 256],
      [16384, 32],
    ]) {
      const input = "🙂Ωx".repeat(size / 4);
      const times = {};
      for (const { api } of lanes) assert.equal(api.append(input), input + "!");
      for (let round = 0; round < 39; round++) {
        for (const { jsStringBuiltins, api } of lanes.reverse()) {
          let sum = 0;
          const start = performance.now();
          for (let j = 0; j < reps; j++) sum += api.append(input).charCodeAt(size);
          const elapsed = performance.now() - start;
          assert.equal(sum, reps * 33);
          if (round >= 8) (times[jsStringBuiltins] ??= []).push((elapsed * 1000) / reps);
        }
      }
      for (const flag of [false, true]) console.log(target, flag, size, median(times[flag]).toFixed(2));
    }
  }
}

if (process.argv[2] === "--roundtrip") {
  await roundtrip();
} else if (process.argv[2] === "--sample") {
  const { name, modules } = JSON.parse(readFileSync(0, "utf8"));
  console.log(JSON.stringify(await measure(name, modules)));
} else {
  console.log(process.version, "median ns/operation, 5 processes, cached receivers");
  for (const name of intl ? ["number", "date", "collator"] : Object.keys(cases)) {
    const input = JSON.stringify({ name, modules: await build(name) });
    const samples = Array.from({ length: 5 }, () => {
      const child = spawnSync(process.execPath, [...process.execArgv, process.argv[1], "--sample"], {
        input,
        encoding: "utf8",
      });
      if (child.status !== 0) throw child.error ?? new Error(child.stderr);
      return JSON.parse(child.stdout);
    });
    console.log(
      name,
      JSON.stringify(
        Object.fromEntries(Object.keys(samples[0]).map((k) => [k, Math.round(median(samples.map((s) => s[k])))])),
      ),
    );
  }
}
