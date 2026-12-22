// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Exact AST differential for the pinned Acorn compiled through required Prepared Standalone, for WasmGC or linear memory.
// Invoke with: node --max-old-space-size=8192 --import tsx tests/dogfood/acorn-prepared-standalone-corpus.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { loadInputs } from "./acorn-corpus.mjs";
import { loadRuntimeInput, runtimeInputDriver, runtimeInputExports } from "./acorn-runtime-input.mjs";
import { setupAcorn } from "./setup-acorn.mjs";

const DEFAULT_OUTPUT = fileURLToPath(new URL("../../.tmp/acorn-prepared-standalone-corpus/", import.meta.url));
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

// Exercise nonzero offsets and location tracking through both public entry points.
const offsetSource = "skip;\r\n  1+2";
const offset = offsetSource.indexOf("1");
const locationOptions = { ecmaVersion: 2025, sourceType: "script", locations: true };

// TokenType contains methods. Compare the public token label and data through the same AST bridge.
function tokenRecords(stream) {
  const tokens = [];
  for (let index = 0; index < 6; index++) {
    const token = stream.getToken();
    tokens.push({ label: token.type.label, value: token.value, start: token.start, end: token.end, loc: token.loc });
  }
  return tokens;
}

// Keep the AST in Wasm and expose only integer handles and primitive projections.
// Entry points consume the string assembled from runtime UTF-16 input.
function buildDriver(inputs) {
  const self = inputs.find(({ name }) => name === "real/acorn.mjs");
  assert.ok(self, "missing pinned self-parse input");
  const cases = inputs.map(
    ({ opts }, index) =>
      `export function case${index}(): number { return store(parse(runtimeInputBuffer.source, ${JSON.stringify(opts)})); }`,
  );
  return `
import {parse} from "./acorn.mjs";
${runtimeInputDriver}
${cases.join("\n")}
// AST handles remain valid until the next parseModule or releaseAstHandles.
export function parseModule(): number {
  releaseAstHandles();
  return store(parse(runtimeInputBuffer.source, ${JSON.stringify(self.opts)}));
}
export function parseSelf(): number {
  var text = runtimeInputBuffer.source;
  var ast = parse(text, ${JSON.stringify(self.opts)});
  if (ast.type !== "Program" || ast.end !== text.length) return -1;
  return +ast.body.length;
}
const astBridge: any = { slots: [] };
export function releaseAstHandles(): number {
  astBridge.slots = [];
  return 0;
}
function store(value: any): number {
  var slots = astBridge.slots;
  var index = +slots.length;
  slots[index] = value;
  return index;
}
export function fields(handle: number): number {
  return store(Object.keys(astBridge.slots[handle]));
}
export function item(handle: number, index: number): number {
  return store(astBridge.slots[handle][index]);
}
export function field(handle: number, key: number): number {
  return store(astBridge.slots[handle][astBridge.slots[key]]);
}
export function kind(handle: number): number {
  var value = astBridge.slots[handle];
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
  return astBridge.slots[handle] === true ? 1 : 0;
}
export function bigintDecimal(handle: number): number {
  return store(String(astBridge.slots[handle]));
}
export function numberValue(handle: number): number {
  return +astBridge.slots[handle];
}
export function length(handle: number): number {
  return +astBridge.slots[handle].length;
}
export function codeUnit(handle: number, index: number): number {
  return +astBridge.slots[handle].charCodeAt(index);
}
export function pattern(handle: number): number {
  return store(astBridge.slots[handle].source);
}
export function flags(handle: number): number {
  return store(astBridge.slots[handle].flags);
}`;
}

function fullTokenRecords(stream) {
  const tokens = [];
  for (;;) {
    const token = stream.getToken();
    const label = token.type.label;
    tokens.push({ label, value: token.value, start: token.start, end: token.end, loc: token.loc });
    if (label === "eof") return tokens;
  }
}

function publicApiDriver(self) {
  return `
import {parseExpressionAt, tokenizer} from "./acorn.mjs";
${tokenRecords.toString()}
${fullTokenRecords.toString()}
export function selfTokens(): number {
  return store(fullTokenRecords(tokenizer(runtimeInputBuffer.source, ${JSON.stringify(self.opts)})));
}
export function expressionAtOffset(): number {
  return store(parseExpressionAt(runtimeInputBuffer.source, ${offset}, ${JSON.stringify(locationOptions)}));
}
export function tokensWithLocations(): number {
  return store(tokenRecords(tokenizer(runtimeInputBuffer.source, ${JSON.stringify(locationOptions)})));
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

function checkCase(module, name, entry, oracleResult, sites, runtimeSource, instance) {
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
    oracle = oracleResult();
    phase = "initialize";
    // The replacement probe deliberately reuses a realm across inputs.
    bridge = instance?.exports ?? new WebAssembly.Instance(module, {}).exports;
    if (!instance) bridge.__module_init();
    if (runtimeSource !== undefined) {
      phase = "input";
      loadRuntimeInput(bridge, runtimeSource);
    }
    phase = "parse";
    const start = performance.now();
    const actual = bridge[entry]();
    parseMs = performance.now() - start;
    phase = "compare";
    if (entry === "parseModule") assert.equal(actual, 0, "fresh parseModule handle table");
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

async function compileCorpus(acornSource, driver, output, backend) {
  const { compileMulti, requiredPreparedAbortBodies, requiredPreparedAbortSites, requiredPreparedEmission } =
    await import("../../src/test262/test262-prepared-entry.ts");
  console.error("[prepared corpus] compiling pinned Acorn and corpus entry points");
  const started = performance.now();
  const result = await compileMulti({ "acorn.mjs": acornSource, "driver.ts": driver }, "driver.ts", {
    backend,
    target: backend === "linear" ? "linear" : "standalone",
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
  assert.equal(emission?.backend, backend);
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
      backend: { type: "string", default: "wasmgc" },
      "out-dir": { type: "string", default: DEFAULT_OUTPUT },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "Usage: node --max-old-space-size=8192 --import tsx tests/dogfood/acorn-prepared-standalone-corpus.mjs",
    );
    console.log("  --backend NAME    wasmgc (default) or linear");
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
  const self = inputs.find(({ name }) => name === "real/acorn.mjs");
  const driver = buildDriver(inputs) + publicApiDriver(self);
  const { parse, parseExpressionAt, tokenizer } = await import(pathToFileURL(entryModulePath).href);
  const artifact = values.wasm
    ? {
        binary: readFileSync(values.wasm),
        filename: resolve(values.wasm),
        sites: values.sites ? JSON.parse(readFileSync(values.sites, "utf8")) : undefined,
      }
    : await compileCorpus(acorn.toString("utf8"), driver, output, values.backend);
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
  const runtimeExports = runtimeInputExports.filter(({ name }) => functions.has(name));
  const runtimeInput = runtimeExports.length === runtimeInputExports.length;
  assert.ok(runtimeInput || (values.wasm && !runtimeExports.length), "incomplete runtime input ABI");
  if (runtimeInput)
    for (const name of ["parseModule", "releaseAstHandles", "selfTokens"])
      assert.ok(functions.has(name), `missing corpus driver export ${name}`);
  if (!values.wasm) {
    assert.ok(functions.has("bigintDecimal"), "missing corpus driver export bigintDecimal");
    writeFileSync(artifact.filename, artifact.binary);
    writeFileSync(join(output, "abort-sites.json"), JSON.stringify(artifact.sites ?? [], null, 2) + "\n");
  }
  const cases = inputs.map((input, index) => ({
    ...checkCase(
      module,
      input.name,
      `case${index}`,
      () => parse(input.src, input.opts),
      artifact.sites,
      runtimeInput ? input.src : undefined,
    ),
    opts: input.opts,
    sourceSha256: sha256(input.src),
  }));
  const apiEntries = [
    ["parseExpressionAt", "expressionAtOffset", () => parseExpressionAt(offsetSource, offset, locationOptions)],
    ["tokenizer", "tokensWithLocations", () => tokenRecords(tokenizer(offsetSource, locationOptions))],
  ];
  // Old replay artifacts predate both API entry points. A new compile, or a partial export set, must run both.
  const checkPublicApi = runtimeInput || apiEntries.some(([, entry]) => functions.has(entry));
  const publicApiCases = checkPublicApi
    ? apiEntries.map(([name, entry, oracle]) =>
        checkCase(module, name, entry, oracle, artifact.sites, runtimeInput ? offsetSource : undefined),
      )
    : null;
  let selfTokenCase = null;
  let selfTokenCount = null;
  if (functions.has("selfTokens")) {
    const expected = fullTokenRecords(tokenizer(self.src, self.opts));
    assert.equal(expected.length, 41890, "pinned Acorn self token count including EOF");
    selfTokenCount = expected.length;
    selfTokenCase = checkCase(
      module,
      "full Acorn self token sequence",
      "selfTokens",
      () => expected,
      artifact.sites,
      runtimeInput ? self.src : undefined,
    );
    console.log(`[prepared corpus] ${selfTokenCount} self tokens including EOF, exact match ${selfTokenCase.ok}`);
  }
  let replacementCases = null;
  if (runtimeInput) {
    const instance = new WebAssembly.Instance(module, {});
    instance.exports.__module_init();
    const first = 'let text = "😀";';
    const second = "";
    replacementCases = [first, second, first].map((src, index) =>
      checkCase(
        module,
        `runtime source replacement ${index + 1}`,
        "parseModule",
        () => parse(src, self.opts),
        artifact.sites,
        src,
        instance,
      ),
    );
    instance.exports.releaseAstHandles();
    assert.equal(instance.exports.kind(0), KINDS.indexOf("undefined"), "released AST handle must not retain its AST");
  }
  const passed = cases.filter(({ ok }) => ok).length;
  const report = {
    acornVersion: version,
    acornSha256: sha256(acorn),
    driverSha256: values.wasm ? null : sha256(driver),
    inputMode: runtimeInput ? "runtime-utf16" : "embedded-legacy-replay",
    binary: { path: artifact.filename, sha256: sha256(artifact.binary), bytes: artifact.binary.length, imports: 0 },
    mode: values.wasm ? "replay" : "required-prepared-compile",
    compileMs: artifact.compileMs ?? null,
    abortBodies: artifact.abortBodies,
    passed,
    total: cases.length,
    cases,
    publicApiCases,
    selfTokenCase,
    selfTokenCount,
    replacementCases,
  };
  const path = join(output, "report.json");
  writeFileSync(path, JSON.stringify(report, null, 2) + "\n");
  console.log(`[prepared corpus] ${passed}/${cases.length} exact AST matches, report ${path}`);
  if (publicApiCases) {
    console.log(
      `[prepared corpus] ${publicApiCases.filter(({ ok }) => ok).length}/${publicApiCases.length} public API matches`,
    );
  } else {
    console.log("[prepared corpus] historical replay artifact has no public API location checks");
  }
  if (!runtimeInput) console.log("[prepared corpus] historical replay uses embedded input");
  const failures = [
    ...cases,
    ...(publicApiCases ?? []),
    ...(replacementCases ?? []),
    ...(selfTokenCase ? [selfTokenCase] : []),
  ].filter(({ ok }) => !ok);
  for (const result of failures) {
    const unsupported = result.oracleUnsupportedValue;
    console.error(`${result.name} [${result.phase}] ${result.error}`);
    if (unsupported)
      console.error(`  Oracle value type ${unsupported.kind} at ${unsupported.path} is outside the bridge`);
  }
  if (failures.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error("[prepared corpus] failed:", error);
  process.exitCode = 2;
});
