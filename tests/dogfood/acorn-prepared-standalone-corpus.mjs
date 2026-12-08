// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Exact AST differential for the pinned Acorn compiled through required Prepared Standalone WasmGC.
// Invoke with: node --max-old-space-size=8192 --import tsx tests/dogfood/acorn-prepared-standalone-corpus.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { loadInputs } from "./acorn-corpus.mjs";
import { setupAcorn } from "./setup-acorn.mjs";

const DEFAULT_OUTPUT = fileURLToPath(new URL("../../.tmp/acorn-prepared-standalone-corpus/", import.meta.url));
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

// Keep the AST in Wasm and expose only integer handles and primitive projections.
// Each case has a no-argument entry because the host cannot construct Acorn's native strings.
function buildDriver(inputs) {
  const self = inputs.find(({ name }) => name === "real/acorn.mjs");
  assert.ok(self, "missing pinned self-parse input");
  const cases = inputs.map(
    ({ src, opts }, index) =>
      `export function case${index}(): number { return store(parse(${JSON.stringify(src)}, {ecmaVersion:${opts.ecmaVersion},sourceType:${JSON.stringify(opts.sourceType)}})); }`,
  );
  return `
import {parse} from "./acorn.mjs";
${cases.join("\n")}
export function parseSelf(): number {
  var text = ${JSON.stringify(self.src)};
  var ast = parse(text, ${JSON.stringify(self.opts)});
  if (ast.type !== "Program" || ast.end !== text.length) return -1;
  return +ast.body.length;
}
const slots: any = [];
function store(value: any): number {
  var index = +slots.length;
  slots[index] = value;
  return index;
}
export function fields(handle: number): number {
  return store(Object.keys(slots[handle]));
}
export function item(handle: number, index: number): number {
  return store(slots[handle][index]);
}
export function field(handle: number, key: number): number {
  return store(slots[handle][slots[key]]);
}
export function kind(handle: number): number {
  var value = slots[handle];
  if (value === null) return 0;
  if (typeof value === "undefined") return 1;
  if (typeof value === "boolean") return 2;
  if (typeof value === "number") return 3;
  if (typeof value === "string") return 4;
  if (typeof value === "bigint") return 8;
  if (Array.isArray(value)) return 5;
  if (typeof value === "object") return 6;
  return 7;
}
export function booleanValue(handle: number): number {
  return slots[handle] === true ? 1 : 0;
}
export function bigintDecimal(handle: number): number {
  return store(String(slots[handle]));
}
export function numberValue(handle: number): number {
  return +slots[handle];
}
export function length(handle: number): number {
  return +slots[handle].length;
}
export function codeUnit(handle: number, index: number): number {
  return +slots[handle].charCodeAt(index);
}
export function pattern(handle: number): number {
  return store(slots[handle].source);
}
export function flags(handle: number): number {
  return store(slots[handle].flags);
}`;
}

// Code 7 also means unknown when replaying older corpus drivers.
const KINDS = ["null", "undefined", "boolean", "number", "string", "array", "object", undefined, "bigint"];
const describeKind = (value) => (value === null ? "null" : Array.isArray(value) ? "array" : typeof value);

function findUnsupportedOracleValue(value, bridge, path = "$") {
  const kind = describeKind(value);
  if (!KINDS.includes(kind) || (kind === "bigint" && !bridge.bigintDecimal)) return { path, kind };
  if (kind === "array" || kind === "object") {
    for (const key of Object.keys(value)) {
      const match = findUnsupportedOracleValue(value[key], bridge, `${path}.${key}`);
      if (match) return match;
    }
  }
}

function checkCase(module, parse, { name, src, opts }, index, sites) {
  const stats = { nodes: 0, objects: 0, arrays: 0, fields: 0, regexps: 0 };
  let path = "$";
  let phase = "oracle";
  let bridge;
  let oracle;
  let parseMs;

  function readString(handle) {
    assert.equal(bridge.kind(handle), KINDS.indexOf("string"), `${path} expected a string`);
    const length = bridge.length(handle);
    assert.ok(Number.isSafeInteger(length) && length >= 0, `${path} invalid string length ${length}`);
    let value = "";
    for (let index = 0; index < length; index++) value += String.fromCharCode(bridge.codeUnit(handle, index));
    return value;
  }

  function compare(handle, expected, currentPath) {
    path = currentPath;
    const kind = describeKind(expected);
    assert.ok(KINDS.includes(kind), `${path}: unsupported oracle value type ${kind}`);
    const actualKind = KINDS[bridge.kind(handle)];
    assert.ok(actualKind, `${path}: unsupported Standalone bridge value type (expected ${kind})`);
    assert.equal(actualKind, kind, path);

    switch (kind) {
      case "null":
      case "undefined":
        return;
      case "boolean":
        assert.equal(bridge.booleanValue(handle), Number(expected), path);
        return;
      case "number":
        assert.equal(bridge.numberValue(handle), expected, path);
        return;
      case "bigint":
        assert.equal(readString(bridge.bigintDecimal(handle)), expected.toString(10), path);
        return;
      case "string":
        assert.equal(readString(handle), expected, path);
        return;
      case "array":
        stats.arrays++;
        assert.equal(bridge.length(handle), expected.length, `${path} array length`);
        break;
    }

    stats.objects++;
    if (typeof expected.type === "string") stats.nodes++;
    if (expected instanceof RegExp) {
      stats.regexps++;
      assert.equal(readString(bridge.pattern(handle)), expected.source, `${path}.source`);
      assert.equal(readString(bridge.flags(handle)), expected.flags, `${path}.flags`);
    }
    const keys = bridge.fields(handle);
    const expectedKeys = Object.keys(expected);
    assert.equal(bridge.length(keys), expectedKeys.length, `${path} own enumerable key count`);
    for (let index = 0; index < expectedKeys.length; index++) {
      stats.fields++;
      const name = expectedKeys[index];
      const keyHandle = bridge.item(keys, index);
      path = `${currentPath}.${name}`;
      assert.equal(readString(keyHandle), name, `${path} own key`);
      compare(bridge.field(handle, keyHandle), expected[name], path);
    }
  }

  try {
    oracle = parse(src, opts);
    phase = "initialize";
    // Each corpus input starts with a fresh realm and an empty AST table.
    bridge = new WebAssembly.Instance(module, {}).exports;
    bridge.__module_init();
    phase = "parse";
    const start = performance.now();
    const actual = bridge[`case${index}`]();
    parseMs = performance.now() - start;
    phase = "compare";
    compare(actual, oracle, "$");
    return { name, ok: true, parseMs, stats };
  } catch (error) {
    const site = bridge?.__js_value_unsupported_site?.value;
    return {
      name,
      ok: false,
      phase,
      path,
      parseMs,
      stats,
      error: String(error?.message ?? error),
      stack: error?.stack?.split("\n").slice(1, 10),
      ...(Number.isInteger(site) && site >= 0 ? { site, detail: sites?.[site] } : {}),
      // This describes the oracle input even when the Wasm parser traps before exposing an AST.
      oracleUnsupportedValue:
        phase === "parse" || phase === "compare" ? findUnsupportedOracleValue(oracle, bridge) : undefined,
    };
  }
}

async function compileCorpus(acornSource, driver, output) {
  const { compileMulti, requiredPreparedAbortBodies, requiredPreparedAbortSites, requiredPreparedEmission } =
    await import("../../src/test262/test262-prepared-entry.ts");
  console.error("[prepared corpus] compiling pinned Acorn and corpus entry points");
  const started = performance.now();
  const result = await compileMulti({ "acorn.mjs": acornSource, "driver.ts": driver }, "driver.ts", {
    backend: "wasmgc",
    target: "standalone",
    deferTopLevelInit: true,
    optimize: false,
    sourceMap: false,
    allowJs: true,
    skipSemanticDiagnostics: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  const compileMs = performance.now() - started;
  assert.ok(result.success, JSON.stringify(result.errors));
  const emission = requiredPreparedEmission(result);
  assert.equal(emission?.backend, "wasmgc");
  assert.equal(emission?.target, "standalone");
  const filename = join(output, "acorn.wasm");
  writeFileSync(filename, result.binary);
  const sites = requiredPreparedAbortSites?.(result);
  const abortBodies = requiredPreparedAbortBodies(result);
  assert.deepEqual(abortBodies, [], "Acorn must compile without abort bodies");
  return { binary: result.binary, filename, sites, compileMs, abortBodies };
}

async function main() {
  const { values } = parseArgs({
    options: {
      wasm: { type: "string" },
      sites: { type: "string" },
      "out-dir": { type: "string", default: DEFAULT_OUTPUT },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "Usage: node --max-old-space-size=8192 --import tsx tests/dogfood/acorn-prepared-standalone-corpus.mjs",
    );
    console.log("  --wasm FILE       replay a compiled corpus driver instead of compiling Acorn");
    console.log("  --sites FILE      attach the compiler's abort sites to replay diagnostics");
    console.log(`  --out-dir DIR     write diagnostics and compiled artifacts (default ${DEFAULT_OUTPUT})`);
    return;
  }
  assert.ok(!values.sites || values.wasm, "--sites applies to --wasm replay");
  const output = resolve(values["out-dir"]);
  mkdirSync(output, { recursive: true });
  const { entryModulePath, version } = setupAcorn();
  const acorn = readFileSync(entryModulePath);
  const inputs = loadInputs({ entryModulePath, includeAcornSelf: true });
  const driver = buildDriver(inputs);
  const { parse } = await import(pathToFileURL(entryModulePath).href);
  const artifact = values.wasm
    ? {
        binary: readFileSync(values.wasm),
        filename: resolve(values.wasm),
        sites: values.sites ? JSON.parse(readFileSync(values.sites, "utf8")) : undefined,
      }
    : await compileCorpus(acorn.toString("utf8"), driver, output);
  const module = new WebAssembly.Module(artifact.binary);
  assert.deepEqual(WebAssembly.Module.imports(module), [], "Prepared Standalone Wasm must have zero imports");
  const functions = new Set(
    WebAssembly.Module.exports(module)
      .filter(({ kind }) => kind === "function")
      .map(({ name }) => name),
  );
  for (const name of [
    "__module_init",
    "fields",
    "item",
    "field",
    "kind",
    "booleanValue",
    "numberValue",
    "length",
    "codeUnit",
    "pattern",
    "flags",
    ...inputs.map((_, index) => `case${index}`),
  ]) {
    assert.ok(functions.has(name), `missing corpus driver export ${name}`);
  }
  if (!values.wasm) {
    assert.ok(functions.has("bigintDecimal"), "missing corpus driver export bigintDecimal");
    writeFileSync(artifact.filename, artifact.binary);
    writeFileSync(join(output, "abort-sites.json"), JSON.stringify(artifact.sites ?? [], null, 2) + "\n");
  }
  const cases = inputs.map((input, index) => ({
    ...checkCase(module, parse, input, index, artifact.sites),
    opts: input.opts,
    sourceSha256: sha256(input.src),
  }));
  const passed = cases.filter(({ ok }) => ok).length;
  const report = {
    acornVersion: version,
    acornSha256: sha256(acorn),
    driverSha256: sha256(driver),
    binary: { path: artifact.filename, sha256: sha256(artifact.binary), bytes: artifact.binary.length, imports: 0 },
    mode: values.wasm ? "replay" : "required-prepared-compile",
    compileMs: artifact.compileMs ?? null,
    abortBodies: artifact.abortBodies,
    passed,
    total: cases.length,
    cases,
  };
  const path = join(output, "report.json");
  writeFileSync(path, JSON.stringify(report, null, 2) + "\n");
  console.log(`[prepared corpus] ${passed}/${cases.length} exact AST matches, report ${path}`);
  for (const result of cases.filter(({ ok }) => !ok)) {
    const unsupported = result.oracleUnsupportedValue;
    console.error(`${result.name} [${result.phase}] ${result.error}`);
    if (unsupported)
      console.error(`  Oracle value type ${unsupported.kind} at ${unsupported.path} is outside the bridge`);
  }
  if (passed !== cases.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error("[prepared corpus] failed:", error);
  process.exitCode = 2;
});
