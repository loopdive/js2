// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { planAsciiTokenRegion } from "../src/ir/analysis/ascii-prefix-loop.js";
import {
  compileMulti,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";

const source = String.raw`
function identifierStart(code, astral) {
  if (code < 128) return code >= 97 && code <= 122;
  return astral && code === 128512;
}
var Scanner = function() { this.input = "ac"; this.pos = 0; this.trace = 0; this.options = {version: 6, locations: false}; this.start = -1; this.context = {override: null}; this.result = 0; };
var methods = Scanner.prototype;
methods.unit = function(i) {
  var code = this.input.charCodeAt(i);
  if (code <= 0xd7ff || code >= 0xdc00) return code;
  var next = this.input.charCodeAt(i + 1);
  return next <= 0xdbff || next >= 0xe000 ? code : (code << 10) + next - 0x35fdc00;
};
methods.current = function() { return this.unit(this.pos); };
methods.word = function() { this.trace = this.trace * 10 + 3; this.result = 100 + this.start; };
methods.other = function(code) { this.trace = this.trace * 10 + 4; this.result = (code !== code ? -1 : code) + this.start; };
methods.dispatch = function(code) {
  if (identifierStart(code, this.options.version >= 6) || code === 92) return this.word();
  return this.other(code);
};

methods.skip = function() {};
methods.eof = function() { this.result = 101; return 113; };
methods.next = function() {
  var context = this.context;
  this.skip();
  this.start = this.pos;
  if (this.options.locations) { this.trace = this.trace * 10 + 7; }
  if (this.pos >= this.input.length) return this.eof();
  if (context.override) return context.override(this);
  else this.dispatch(this.current());
};
function witness(row) {
  /** @type {any} */ var scan = new Scanner();
  if (row === 1) scan.input = "\x00";
  if (row === 2) scan.input = "😀";
  if (row === 3) scan.pos = -1;
  if (row === 4) scan.pos = 9;
  if (row === 5) Object.defineProperty(scan, "pos", { writable: false });
  if (row === 6) scan.unit = function() { this.trace = this.trace * 10 + 1; return 43; };
  if (row === 7) scan.current = function() { this.trace = this.trace * 10 + 1; return 47; };
  if (row === 8) Object.defineProperty(String.prototype, "charCodeAt", {
    value: function() { return 53; }, configurable: true, writable: true,
  });
  if (row === 9) Object.defineProperty(scan, "dispatch", {
    get: function() {
      this.trace = this.trace * 10 + 1;
      this.input = "a?";
      this.pos = 1;
      return methods.dispatch;
    },
  });
  if (row === 10) Object.defineProperty(scan, "current", {
    get: function() {
      this.trace = this.trace * 10 + 1;
      this.dispatch = function() { return 59; };
      return function() { this.trace = this.trace * 10 + 2; return 61; };
    },
  });
  if (row === 11) Object.defineProperty(scan, "input", {
    get: function() { this.trace = this.trace * 10 + 1; return "Z"; },
  });
  if (row === 12) {
    var options = scan.options;
    Object.defineProperty(scan, "options", {
      get: function() { this.trace = this.trace * 10 + 2; return options; },
    });
  }
  if (row === 13) Object.defineProperty(scan.options, "version", {
    get: function() {
      scan.trace = scan.trace * 10 + 2;
      scan.word = function() { this.trace = this.trace * 10 + 5; return 71; };
      return 6;
    },
  });
  if (row === 14) Object.defineProperty(scan, "word", {
    get: function() {
      this.trace = this.trace * 10 + 2;
      return function() { this.trace = this.trace * 10 + 3; return 73; };
    },
  });
  if (row === 15) scan.input = "\\";
  if (row === 16) {
    var version = {};
    Object.defineProperty(version, "valueOf", {
      value: function() { scan.trace = scan.trace * 10 + 2; return 6; },
    });
    scan.options.version = version;
  }
  if (row === 17) {
    scan.input = "?";
    Object.defineProperty(scan, "other", {
      get: function() {
        this.trace = this.trace * 10 + 5;
        return function(code) {
          this.trace = this.trace * 10 + 6;
          return code + 11;
        };
      },
    });
  }
  if (row === 18) Object.defineProperty(scan, "dispatch", {
    get: function() {
      this.trace = this.trace * 10 + 1;
      return function(code) { this.trace = this.trace * 10 + 4; return code; };
    },
  });
  if (row === 19) scan.skip = function() { this.input = "a?"; this.pos = 1; };
  if (row === 20) scan.options.locations = true;
  if (row === 21) scan.context.override = function(owner) { owner.result = owner.start + 73; return 127; };
  if (row === 22) Object.defineProperty(scan.context, "override", {
    get: function() { scan.trace = scan.trace * 10 + 9; return null; },
  });
  if (row === 23) Object.defineProperty(scan, "start", {
    set: function(value) { this.pos = value + 1; this.trace = this.trace * 10 + 8; },
    get: function() { return 61; },
  });
  if (row === 24) Object.defineProperty(scan, "start", { writable: false });
  if (row === 25) scan.options.locations = "truthy";
  var completion;
  try {
    completion = scan.next();
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return 100001;
  }
  return scan.result + 1000 * scan.trace + scan.start + 1000000 * (completion === undefined ? 0 : completion);
}
`;

function plans(subject: string): number {
  const file = ts.createSourceFile(
    "scanner.mjs",
    subject + "\nexport {};",
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  let count = 0;
  function visit(node: ts.Node) {
    if (ts.isBlock(node) && ts.isFunctionExpression(node.parent) && planAsciiTokenRegion(node)) count++;
    ts.forEachChild(node, visit);
  }
  visit(file);
  return count;
}

it("selects the exact token suffix and immutable ASCII classifier", () => {
  expect(plans(source)).toBe(1);
  expect(plans(source + "\nidentifierStart = function() { return false; };")).toBe(0);
  expect(plans(source.replace("return code >= 97 && code <= 122;", "return astral && code >= 97;"))).toBe(0);
  expect(plans(source.replace("return this.other(code);", "return this.other(code + 1);"))).toBe(0);
  expect(plans(source.replace("this.options.version >= 6", "this.options.version > 6"))).toBe(0);

  expect(plans(source.replace("else this.dispatch(this.current());", "else this.current();"))).toBe(0);
  expect(plans(source.replace("if (code <= 0xd7ff", "if (code < 100"))).toBe(0);
  expect(plans(source.replace("var code = this.input", "using code = this.input"))).toBe(0);
  expect(
    plans(
      source.replace(
        "methods.current = function() { return this.unit(this.pos); };",
        "(methods.current = function() { return this.unit(this.pos); });",
      ),
    ),
  ).toBe(0);
  expect(plans(source.replace("return this.unit(this.pos);", "this.trace++; return this.unit(this.pos);"))).toBe(0);
});

it("retains observable property and method effects in the token suffix", async () => {
  const rows = Array.from({ length: 26 }, (_, i) => "row" + i);
  const subject =
    source + rows.map((name, i) => "export function " + name + "() { return +witness(" + i + "); }").join("\n");
  const driver =
    "import { " +
    rows.join(", ") +
    ' } from "./scanner.mjs";\n' +
    rows.map((name, i) => "export function count" + i + "(): number { return +" + name + "(); }").join("\n");
  const result = await compileMulti({ "scanner.mjs": subject, "driver.ts": driver }, "driver.ts", {
    backend: "wasmgc",
    target: "standalone",
    deferTopLevelInit: true,
    optimize: false,
    emitWat: true,
    allowJs: true,
    sourceMap: false,
    skipSemanticDiagnostics: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  expect(requiredPreparedEmission(result)?.target).toBe("standalone");
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  const functions = result.wat!.split(/^ {2}\(func /m).slice(1);
  const target = functions.findIndex((body) =>
    body.split("\n", 1)[0]?.includes("source-objects:js.object.try-ascii-token-region"),
  );
  expect(target).toBeGreaterThanOrEqual(0);
  const dispatch = functions[target];
  const call = new RegExp(`call ${target}\\s*$`, "m");
  expect(functions.some((body, index) => index !== target && call.test(body))).toBe(true);
  expect(dispatch).toContain("array.get_u");
  expect(dispatch).toContain("struct.set");
  const module = new WebAssembly.Module(result.binary as BufferSource);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  for (const [i] of rows.entries()) {
    const expected = runInNewContext('"use strict";\n' + source + "\nwitness(" + i + ");");
    const { exports } = new WebAssembly.Instance(module);
    (exports.__module_init as () => void)();
    expect((exports["count" + i] as () => number)(), "variant " + i).toBe(expected);
  }
}, 60_000);
