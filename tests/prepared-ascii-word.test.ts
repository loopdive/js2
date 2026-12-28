// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import type { Instr } from "../src/ir/types.js";
import {
  HASHED_STRING_HASH_FIELD,
  HASHED_STRING_SLOT_HINT_FIELD,
} from "../src/runtime/wasmgc/values/string-layouts.js";
import {
  NATIVE_OBJECT_INITIAL_CAPACITY,
  nativeStringLiteralHash,
} from "../src/shared/contracts/ordinary-record-layout.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { planAsciiPrefix, planAsciiWordEnd, planAsciiWordEntry } from "../src/ir/analysis/ascii-prefix-loop.js";
import {
  compileMulti,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";

const source = String.raw`
function wordCode(unit, version) {
  if (unit < 128) return unit >= 97 && unit <= 122;
  return version && unit === 233;
}
var Scanner = function() { this.input = "abc;"; this.pos = 0; this.opts = {v: 6}; this.trace = 0; this.seed = ""; };
var methods = Scanner.prototype;
methods.unit = function(i) { return this.input.charCodeAt(i); };
methods.current = function() { return this.unit(this.pos); };
methods.word = function() {
  var word = this.seed, first = true, chunkStart = this.pos;
  var version = this.opts.v >= 6;
  while (this.pos < this.input.length) {
    var unit = this.current();
    if (wordCode(unit, version)) {
      this.pos += unit <= 65535 ? 1 : 2;
    } else if (unit === 92) {
      word += this.input.slice(chunkStart, this.pos);
      this.pos += 2;
      word += first ? "F" : "L";
      chunkStart = this.pos;
    } else {
      break;
    }
    first = false;
  }
  return word + this.input.slice(chunkStart, this.pos);
};
function witness(row) {
  /** @type {any} */ var scan = new Scanner();
  if (row === 1) scan.input = "abc";
  if (row === 2) scan.input = "abé;";
  if (row === 3) scan.input = "\\ua;";
  if (row === 4) scan.input = "ab\\uz;";
  if (row === 5) scan.input = "";
  if (row === 6) scan.input = "?";
  if (row === 7) Object.defineProperty(String.prototype, "slice", {
    value: function(a, b) { scan.trace += 1; return "different"; }, configurable: true, writable: true,
  });
  if (row === 8) Object.defineProperty(scan, "current", {
    get: function() { this.trace += 2; return function() { return 63; }; },
  });
  if (row === 9) {
    var old = scan.opts;
    Object.defineProperty(scan, "opts", { get: function() { this.pos = 2; return old; } });
  }
  if (row === 10) Object.defineProperty(scan, "pos", { writable: false });
  if (row === 11) scan.input = "abc" + "def;";
  if (row === 12) scan.pos = -1;
  if (row === 13) scan.input = "abc😀;";
  if (row === 14) scan.seed = "P";
  if (row === 15) Object.defineProperty(String.prototype, "slice", {
    get: function() {
      scan.trace += scan.pos;
      return function(a, b) { return "accessor"; };
    },
  });
  if (row === 22) {
    var alias = String.prototype;
    alias.charCodeAt = function() { scan.trace += 3; return 63; };
  }
  if (row === 23) {
    delete String.prototype.slice;
    Object.defineProperty(Object.prototype, "slice", {
      get: function() {
        scan.trace += typeof this === "string" ? 7 : 99;
        return function() { return "inherited"; };
      },
    });
  }
  var result = "";
  try { result = scan.word(); }
  catch (error) { return error instanceof TypeError ? -7 : -8; }
  var x = 0;
  for (var k = 0; k < result.length; k++) { x = x * 31 + result.charCodeAt(k); }
  return x + scan.pos * 17 + scan.trace * 100000;
}
`;

const entrySource = source
  .replace('this.seed = "";', 'this.seed = ""; this.escaped = true;')
  .replace("  var word = this.seed,", '  this.escaped = false;\n  var word = "",')
  .replace("      word += this.input.slice", "      this.escaped = true;\n      word += this.input.slice")
  .replace(
    '  var result = "";',
    `
  if (row === 16) {
    var escaped = true;
    Object.defineProperty(scan, "escaped", {
      get: function() { return escaped; },
      set: function(value) { scan.trace = scan.trace * 10 + 3; escaped = value; scan.pos = 1; },
    });
  }
  if (row === 17) Object.defineProperty(scan, "escaped", { writable: false });
  if (row === 18) {
    var versionObject = {};
    Object.defineProperty(versionObject, "valueOf", {
      value: function() { scan.trace += scan.escaped ? 5 : 6; scan.pos = 1; return 6; },
    });
    scan.opts.v = versionObject;
  }
  if (row === 19) {
    scan.opts = scan;
    scan.v = 6;
  }
  if (row === 20) Object.defineProperty(scan.opts, "v", {
    get: function() { scan.trace += scan.escaped ? 7 : 8; scan.input = "z;"; return 6; },
  });
  if (row === 21) {
    delete scan.escaped;
    Object.defineProperty(Scanner.prototype, "escaped", {
      get: function() { return true; },
      set: function(value) { this.trace += value ? 13 : 11; this.pos = 1; },
    });
  }
  var result = "";
  `,
  )
  .replace("return x + scan.pos", "return x + (scan.escaped ? 99999 : 0) + scan.pos");

function plans(sourceText: string, entry = false): number {
  const file = ts.createSourceFile(
    "word.mjs",
    sourceText + "\nexport {};",
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  let count = 0;
  function visit(node: ts.Node) {
    if (entry && ts.isBlock(node) && planAsciiWordEntry(node)) count++;
    if (!entry && ts.isWhileStatement(node)) {
      const prefix = planAsciiPrefix(node);
      if (prefix && planAsciiWordEnd(node, prefix)) count++;
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return count;
}

it("proves only a terminal ASCII exit with the original slice range", () => {
  expect(plans(source)).toBe(1);
  expect(plans(source.replace("} else if (unit === 92)", "} else if (unit > 92)"))).toBe(0);
  expect(
    plans(
      source
        .replace("slice(chunkStart, this.pos);", "slice(chunkStart, this.pos + 1);")
        .replace(
          "return word + this.input.slice(chunkStart, this.pos);",
          "return word + this.input.slice(chunkStart, this.pos + 1);",
        ),
    ),
  ).toBe(0);
  expect(
    plans(source.replace("return word + this.input.slice", "this.trace++;\n  return word + this.input.slice")),
  ).toBe(0);
  expect(plans(source.replace("return word + this.input.slice", "return externalWord + this.input.slice"))).toBe(0);
});

async function compileWord(subject: string, driver: string) {
  const result = await compileMulti({ "word.mjs": subject, "driver.ts": driver }, "driver.ts", {
    backend: "wasmgc",
    target: "standalone",
    deferTopLevelInit: true,
    optimize: false,
    allowJs: true,
    sourceMap: false,
    skipSemanticDiagnostics: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  expect(requiredPreparedEmission(result)?.target).toBe("standalone");
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  return result;
}

async function runRows(source: string, length: number, feature: string, additional: readonly number[] = []) {
  const variants = [...Array.from({ length }, (_, i) => i), ...additional];
  const rows = variants.map((i) => "row" + i);
  const subject =
    source +
    rows.map((name, i) => "export function " + name + "() { return +witness(" + variants[i] + "); }").join("\n");
  const driver =
    "import { " +
    rows.join(", ") +
    ' } from "./word.mjs";\n' +
    rows.map((name, i) => "export function count" + i + "(): number { return +" + name + "(); }").join("\n");
  const result = await compileWord(subject, driver);
  expect(Buffer.from(result.binary).includes(feature)).toBe(true);
  const module = new WebAssembly.Module(result.binary as BufferSource);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  for (const [i] of rows.entries()) {
    const expected = runInNewContext('"use strict";\n' + source + "\nwitness(" + variants[i] + ");");
    const { exports } = new WebAssembly.Instance(module);
    (exports.__module_init as () => void)();
    expect((exports["count" + i] as () => number)(), "variant " + i).toBe(expected);
  }
}

it("preserves the slice, cursor, original replacements, escapes, Unicode and errors", async () => {
  await runRows(source, 16, "js.object.scan-ascii-word", [22, 23]);
}, 60_000);

it("proves the complete word entry only for independent local bindings and data keys", () => {
  expect(plans(entrySource, true)).toBe(1);
  expect(plans(source, true)).toBe(0);
  expect(plans(entrySource.replace("this.escaped = false;", "this.pos = false;"), true)).toBe(0);
  expect(
    plans(
      entrySource
        .replace("var version = this.opts.v", "var chunkStart = this.opts.v")
        .replace("if (wordCode(unit, version))", "if (wordCode(unit, chunkStart))"),
      true,
    ),
  ).toBe(0);
});

it("commits an ASCII word once and preserves observable flag, option and cursor fallbacks", async () => {
  await runRows(entrySource, 24, "js.object.try-ascii-word-entry");
}, 60_000);

it("reuses the matched word hash without trusting a stale property slot", async ({ onTestFinished }) => {
  // The pair from #3518 collides even in the stored hash. The two short
  // alternatives share length and boundaries but differ in their interior.
  const short = "1fuolpc",
    collision = "0egfk4u",
    long = "x".repeat(256);
  expect(nativeStringLiteralHash(short)).toBe(nativeStringLiteralHash(collision));
  const pattern = `^(?:1xxxxxc|${short}|${long}|for|if|do|try|while)$`;
  const subject =
    entrySource
      .split("function witness(")[0]!
      .replace("unit >= 97 && unit <= 122", "unit >= 97 && unit <= 122 || unit >= 48 && unit <= 57") +
    `
    function lookup(row) {
      // The dynamic method probe is enabled in sources containing a RegExp literal.
      var re = row === 3 ? /x/ : new RegExp((0, "${pattern}"));
      var key = row === 0 ? "${short}" : row === 1 ? "${long}" : "1yyyzzc";
      var other = row === 0 ? "${collision}" : "b";
      var scanner = new Scanner(), table = Object.create(null), seen = 0;
      scanner.input = "!" + key + ";";
      scanner.pos = 1;
      // Reflect on the scanner so it uses the ordinary layout accepted by the word reader.
      if (!Object.getOwnPropertyDescriptor(scanner, "input").writable) return -3;
      var word = scanner.word();
      if (!re.test(word)) return -1;
      table[key] = 2;
      var before = table[word];
      delete table[key];
      table[other] = 9;
      Object.defineProperty(table, key, {
        configurable: true, get: function() { seen++; return this[other]; }
      });
      if (!re.test(word)) return -2;
      var during = table[word];
      delete table[key];
      table[key] = 5;
      return seen * 1000 + before * 100 + during * 10 + table[word];
    }
  `;
  const spy = vi.spyOn(emitter, "emitBinary");
  onTestFinished(() => {
    spy.mockRestore();
  });
  await compileWord(
    subject + "\nexport {lookup};",
    'import {lookup} from "./word.mjs"; export function evaluate(row:number):number {return +lookup(row);}',
  );
  const mod = structuredClone(lastEmitted(spy)!);
  const indexed = mod.functions.find((f) => f.name === "__regexp_indexed_test");
  const probe = mod.functions.find((f) => f.name.endsWith("js.object.try-regexp-test"));
  if (!indexed || !probe) throw Error("missing indexed RegExp test");
  indexed.body.unshift(...counter(mod, "visits"));
  // Count entry into the bounded candidate loop separately from the full scan.
  const buckets = indexed.body.find((op) => op.op === "if" && op.then.some((x) => x.op === "loop"));
  if (buckets?.op !== "if") throw Error("missing packed test");
  buckets.then.unshift(...counter(mod, "packed"));
  const writes = counter(mod, "writes"),
    fresh = counter(mod, "fresh");
  const hash = mod.globals.length;
  counter(mod, "hash");
  const hint = mod.globals.length;
  counter(mod, "hint");
  walkInstructionDag(probe.body, (op) => {
    if (op.op !== "if") return;
    const store = op.then.at(-1);
    if (store?.op !== "struct.set" || store.fieldIdx !== HASHED_STRING_HASH_FIELD) return;
    // Replay only the checked subject load. Observe the cache before and after the write.
    const load = op.then.slice(0, -2);
    expect(load.every((x) => x.op === "local.get" || x.op === "ref.cast" || x.op === "ref.cast_null")).toBe(true);
    const read = (fieldIdx: number): Instr[] => [...load, { op: "struct.get", typeIdx: store.typeIdx, fieldIdx }];
    op.then.push(
      ...writes,
      ...read(HASHED_STRING_HASH_FIELD),
      { op: "global.set", index: hash },
      ...read(HASHED_STRING_SLOT_HINT_FIELD),
      { op: "global.set", index: hint },
    );
    op.then.unshift(
      ...read(HASHED_STRING_HASH_FIELD),
      { op: "i32.eqz" },
      { op: "if", blockType: { kind: "empty" }, then: fresh },
    );
  });
  const wasm = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
  for (const [row, word] of [short, long, "1yyyzzc"].entries()) {
    const { exports } = new WebAssembly.Instance(wasm);
    (exports.__module_init as () => void)();
    const expected = runInNewContext(subject + "\nlookup(" + row + ");");
    expect((exports.evaluate as (row: number) => number)(row), "row " + row).toBe(expected);
    const count = (name: string) => Number((exports[name] as WebAssembly.Global).value);
    expect(count("visits")).toBe(row === 2 ? 1 : 2);
    expect(count("packed")).toBe(row === 1 ? 0 : count("visits"));
    expect(count("writes")).toBe(row === 2 ? 0 : 2);
    if (row === 2) continue;
    expect(count("fresh")).toBe(1);
    expect(count("hash")).toBe(nativeStringLiteralHash(word));
    expect(count("hint")).toBe(nativeStringLiteralHash(word) & (NATIVE_OBJECT_INITIAL_CAPACITY - 1));
  }
}, 60_000);
