// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { lastEmitted } from "./helpers/emitted-module.js";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { compileFixture, regionPlans, scanner } from "./helpers/prepared-ascii-scanner.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";
import { analyzeMultiSource } from "../src/checker/index.js";
import { prepareOrdinaryObjectAccessResolver } from "../src/frontend/builtins/prepare-ordinary-object-access.js";
import * as runtime from "../src/runtime/wasmgc/values/advance-ascii-prefix-body.js";
import * as emitter from "../src/emit/binary.js";
import { physicalFunctionIndex } from "../src/wasm/physical/validate-module.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { neutralModule } from "./helpers/neutral-programs.js";
import { ASCII_WORD_ENTRY_METHOD_PROOF } from "../src/shared/contracts/ascii-word-entry.js";
import { ASCII_TOKEN_REGION_PUNCTUATION } from "../src/shared/contracts/ascii-token-region.js";
import { asciiDispatchParent } from "../src/backend/wasmgc/program/ascii-dispatch-parent.js";
import { BUILTIN_REALM_INITIALIZED } from "../src/runtime/wasmgc/values/builtin-function-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";

const skipScanner = scanner
  .replace("{override: null}", "{override: null, preserve: false}")
  .replace(
    "methods.skip = function() {};",
    `methods.skip = function() {
      done: while (this.pos < this.input.length) {
        var ch = this.input.charCodeAt(this.pos);
        switch (ch) {
          case 32: ++this.pos; break;
          default: break done;
        }
      }
    };`,
  )
  .replace("this.skip();", "if (!context || !context.preserve) { this.skip(); }");

const source =
  scanner +
  String.raw`function reboundPrimitiveFinish() {
  this.trace = this.trace * 10 + 3;
  kinds = "wxyz";
  return methods.finish;
}
function reboundFinish() {
  this.trace = this.trace * 10 + 2;
  kinds.paren = 83;
  return methods.finish;
}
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
  if (row >= 26) scan.input = row === 35 ? "," : row === 34 ? ";" : "(";
  if (row === 27) Object.defineProperty(kinds, "paren", {
    get: function() { scan.trace = scan.trace * 10 + scan.pos; ++scan.pos; return 43; },
  });
  if (row === 28) Object.defineProperty(scan, "finish", { get: reboundFinish });
  if (row === 29) scan.other = function(code) { this.trace = 47; this.result = code; };
  if (row === 30) Object.defineProperty(scan, "other", {
    get: function() { scan.trace = scan.trace * 10 + scan.pos + 3; return function(code) { this.result = +code; }; },
  });
  if (row === 31) {
    var position = 0;
    Object.defineProperty(scan, "pos", {
      get: function() { scan.trace = scan.trace * 10 + 1; return position; },
      set: function(value) { scan.trace = scan.trace * 10 + 2; position = value; },
    });
  }
  if (row === 32) Object.defineProperty(scan, "pos", { writable: false });
  if (row === 36) { scan.input = "!"; kinds = "abc"; }
  if (row === 37) {
    scan.input = "!";
    Object.defineProperty(scan, "finish", { get: reboundPrimitiveFinish });
  }
  if (row === 33) Object.defineProperty(kinds, "paren", {
    get: function() { scan.trace = scan.trace * 10 + scan.pos; throw new TypeError("token getter"); },
  });
  if (row >= 38) scan.input = row === 41 ? "(" : "  (";
  if (row === 39) Object.defineProperty(scan, "pos", { writable: false });
  if (row === 40) Object.defineProperty(scan, "other", {
    get: function() {
      scan.trace = scan.pos * 10 + scan.start;
      return function(code) { this.result = +code; };
    },
  });
  if (row === 41) {
    scan.pos = -0;
    Object.defineProperty(scan, "finish", {
      get: function() {
        this.trace = 1 / this.start === -Infinity ? 7 : 9;
        return methods.finish;
      },
    });
  }
  if (row === 42) scan.options.locations = undefined;
  if (row === 43) scan.options.locations = 0;
  if (row === 44) Object.defineProperty(scan.options, "locations", {
    get: function() { scan.trace = scan.trace * 10 + 3; return false; },
  });
  if (row === 45) scan.context.override = undefined;
  if (row === 46) scan.context.preserve = "truthy";
  if (row === 47) Object.defineProperty(scan.context, "preserve", {
    get: function() { scan.trace = scan.trace * 10 + 7; return false; },
  });
  if (row === 48) scan.context.override = "";
  if (row === 49) scan.context.preserve = {};
  var completion;
  try {
    completion = scan.next();
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return 100001 + 10 * scan.trace;
  }
  return scan.result + 1000 * scan.trace + scan.start + 1000000 * (completion === undefined ? 0 : completion);
}
`;

function plans(subject: string, punctuation = false): number {
  const file = ts.createSourceFile(
    "scanner.mjs",
    subject + "\nexport {};",
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  return regionPlans(file).filter((plan) => !punctuation || plan.punctuation).length;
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

it("proves the exact shared punctuation terminal and its source binding", () => {
  expect(plans(source, true)).toBe(1);
  expect(plans(source.replace("switch (code) {", "switch (code) { case 1: let kinds; break;"), true)).toBe(0);
  expect(plans(source.replace("switch (code) {", "switch (code) { case evaluate(): break;"), true)).toBe(0);
  expect(plans(source.replace("function(code) {\n  switch (code)", "function(kinds) {\n  switch (kinds)"), true)).toBe(
    0,
  );
  expect(plans(source.replace("this.skip();\n  this.start", "var kinds = this.skip();\n  this.start"), true)).toBe(0);
  for (const field of ["start", "pos"]) {
    const alias = scanner
      .replace("methods.other =", "methods." + field + "=")
      .replace("this.other(code)", "this." + field + "(code)");
    expect(plans(alias)).toBe(1);
    expect(plans(alias, true)).toBe(0);
  }
});

const typedTokens = scanner
  .replace(
    "/** @type {any} */ var kinds = { end: 0, paren: 41, semi: 61, comma: 47 };",
    "const kinds = { end: 0, get stack() { return 41; }, semi: 61, comma: 47, length: 3 };",
  )
  .replace("return this.finish(kinds.paren);", "return this.finish(kinds.stack);");

it("keeps the original getter property access and its exact Prepared intent", () => {
  const key = "typed.mjs";
  const ast = analyzeMultiSource({ [key]: typedTokens + "\nexport {};" }, key, undefined, { allowJs: true });
  const [region] = regionPlans(ast.entryFile);
  const stack = region?.punctuation?.keys.find(({ code }) => code === 40)?.token;
  expect(stack).toBeDefined();
  const ordinary = prepareOrdinaryObjectAccessResolver(ast.checker, ast.sourceFiles, {
    carries: () => false,
    returnsDynamic: () => false,
    needsDynamicCarrier: () => false,
    realmOwnsLiterals: true,
    isStruct: () => false,
    isNumberVector: () => false,
  });
  expect(ordinary.preparedOrdinaryPropertyRead(stack!)).toEqual({
    key: "stack",
    resultType: { kind: "val", val: { kind: "f64" } },
  });
});

it("retains observable property and method effects in the token suffix", async () => {
  const rows = Array.from({ length: 50 }, (_, i) => "row" + i);
  const withSkip = source.replace(scanner, skipScanner);
  const subject =
    withSkip + rows.map((name, i) => "export function " + name + "() { return +witness(" + i + "); }").join("\n");
  const driver =
    "import { " +
    rows.join(", ") +
    ' } from "./scanner.mjs";\n' +
    rows.map((name, i) => "export function count" + i + "(): number { return +" + name + "(); }").join("\n");
  const result = await compileFixture(subject, driver);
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
    const expected = runInNewContext('"use strict";\n' + withSkip + "\nwitness(" + i + ");");
    const { exports } = new WebAssembly.Instance(module);
    (exports.__module_init as () => void)();
    expect((exports["count" + i] as () => number)(), "variant " + i).toBe(expected);
  }
}, 60_000);

const previewScanner =
  skipScanner.replace("case 33:", "case 36: return this.symbol(); case 33:") +
  String.raw`
methods.symbol = function() {
  var c = this.input.charCodeAt(this.pos + 1);
  if (c >= 50 && c <= 59) { this.result = 23; return; }
  var t = this.input.charCodeAt(this.pos + 3);
  if (this.options.version >= 4 && c === 126 && t === 58) { this.result = 24; }
  else { ++this.pos; return this.finish(kinds.comma); }
};
`;

it("takes the guarded punctuation exit and misses a replaced dispatcher", async () => {
  const [region] = regionPlans(
    ts.createSourceFile("scanner.mjs", previewScanner + "\nexport {};", ts.ScriptTarget.Latest, true),
  );
  expect(region?.skip).toBeDefined();
  expect(region?.punctuation?.preview?.code).toBe(36);
  const subject =
    previewScanner +
    String.raw`
export function preview() {
  var scan = new Scanner();
  scan.input = "  $x";
  Object.keys(scan);
  scan.next();
  return +scan.result;
}
export function hit() {
  var scan = new Scanner();
  scan.input = "  (";
  // The region reads ordinary objects: one whose keys are listed is none of the structs of #9165.
  Object.keys(scan);
  scan.next();
  return +scan.result;
}
export function miss() {
  var scan = new Scanner();
  scan.input = "  (";
  scan.other = function(code) { this.result = +code; };
  scan.next();
  return +scan.result + 100 * scan.start + 1000 * scan.pos;
}
`;
  const driver = String.raw`
import { hit, miss, preview } from "./scanner.mjs";
export function previewWasm(): number { return +preview(); }
export function hitWasm(): number { return +hit(); }
export function missWasm(): number { return +miss(); }
`;
  const original = runtime.buildAdvanceAsciiPrefixDefinition;
  const spy = vi.spyOn(runtime, "buildAdvanceAsciiPrefixDefinition").mockImplementation((operands, mode) => {
    const emitted = original(operands, mode);
    if (mode.kind !== "dispatch") return emitted;
    const [guard, miss] = emitted.body;
    if (guard?.op !== "block" || !miss) throw new Error("expected the ASCII token region");
    const index = guard.body.findIndex((op) => {
      if (op.op !== "block") return false;
      const flag = op.body.at(-3);
      return flag?.op === "i32.const" && flag.value === ASCII_TOKEN_REGION_PUNCTUATION;
    });
    const punctuation = guard.body[index];
    if (punctuation?.op !== "block" || punctuation.body.at(-1)?.op !== "return")
      throw new Error("expected the punctuation exit");
    walkInstructionDag(guard.body.slice(0, index), (op) => {
      expect(op.op).not.toBe("record.set");
    });
    const stores = punctuation.body.flatMap((op, i) => (op.op === "record.set" ? [i] : []));
    expect(stores).toHaveLength(2);
    for (const i of stores) expect(punctuation.body[i - 1]?.op).toBe("integer.box");
    const body = [...guard.body];
    body[index] = { ...punctuation, body: [...punctuation.body.slice(0, -1), { op: "unreachable" }] };
    return { ...emitted, body: [{ ...guard, body }, miss] };
  });
  try {
    const result = await compileFixture(subject, driver);
    if (!result.success) throw new Error(JSON.stringify(result.errors));
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = new WebAssembly.Module(result.binary as BufferSource);
    const instantiate = () => {
      const { exports } = new WebAssembly.Instance(mod);
      (exports.__module_init as () => void)();
      return exports;
    };
    expect(instantiate().previewWasm).toThrow(WebAssembly.RuntimeError);
    expect(instantiate().hitWasm).toThrow(WebAssembly.RuntimeError);
    expect((instantiate().missWasm as () => number)()).toBe(2240);
  } finally {
    spy.mockRestore();
  }
}, 60_000);

function parentAudit() {
  const mod = neutralModule();
  mod.types.push(
    { kind: "struct", name: "root", fields: [] },
    { kind: "sub", name: "childSub", final: true, superType: 0, type: { kind: "struct", name: "child", fields: [] } },
    { kind: "func", params: [], results: [] },
  );
  const slots = { state: 0, initialize: 1, object: 0 };
  const entry: NeutralInstr[] = [
    { op: "global.get", index: slots.state },
    { op: "i32.const", value: BUILTIN_REALM_INITIALIZED },
    { op: "i32.ne" },
    { op: "br_if", depth: 0 },
    { op: "local.tee", index: 1 },
    { op: "local.get", index: 1 },
    { op: "record.get", type: slots.object, field: OBJECT_FIELD.proto },
    { op: "local.set", index: 2 },
    { op: "call", funcIdx: 2 },
  ];
  mod.functions.push(
    {
      name: "dispatch",
      typeIdx: 2,
      exported: false,
      locals: [],
      body: [{ op: "block", blockType: { kind: "empty" }, body: entry }],
    },
    {
      name: "initialize",
      typeIdx: 2,
      exported: false,
      locals: [],
      body: [
        { op: "global.get", index: slots.state },
        { op: "i32.const", value: -1 },
        { op: "i32.eq" },
        { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
        { op: "global.get", index: slots.state },
        { op: "if", blockType: { kind: "empty" }, then: [{ op: "return" }] },
        { op: "global.set", index: slots.state },
      ],
    },
    { name: "lookup", typeIdx: 2, exported: false, locals: [], body: [{ op: "call", funcIdx: 1 }] },
  );
  const audit = () => asciiDispatchParent(mod, slots, 0, 1, [0, 1, 2]);
  return { mod, entry, slots, audit };
}

it("separates entry invalidation and global stores from the parent proof", () => {
  const { mod, slots } = parentAudit();
  const proof = () => asciiDispatchParent(mod, { ...slots, propEntry: 3 }, 0, 1, [0, 1, 2])?.effects;
  const callee = mod.functions[2]!.body;
  callee.push({ op: "record.set", type: 3, field: PROP_ENTRY_FIELD.value }, { op: "global.set", index: 4 });
  expect(proof()).toEqual({ stableDescriptors: true, globals: new Set([4]) });
  callee.push({ op: "record.set", type: 3, field: PROP_ENTRY_FIELD.flags });
  expect(proof()?.stableDescriptors).toBe(false);
  callee.push({ op: "function.call", type: 2 });
  expect(proof()).toBeUndefined();
});

it("keeps the parent proof only across calls whose effects cannot reach the continuation", () => {
  const { mod, entry, audit } = parentAudit();
  const lookup = mod.functions[2]!.body;
  mod.functions.push({
    name: "construct",
    typeIdx: 2,
    exported: false,
    locals: [],
    body: [{ op: "record.set", type: 1, field: OBJECT_FIELD.flags }],
  });
  const create = { op: "call", funcIdx: 3 } as const;
  const fail = [create, { op: "throw", tagIdx: 0 }] satisfies NeutralInstr[];
  const blockType = { kind: "empty" } as const;
  lookup.push({ op: "if", blockType, then: fail });
  expect(audit()).toEqual({ owner: 1, parent: 2 });

  // One shared instruction, but only the first occurrence exits.
  lookup.push({ op: "if", blockType, then: [create] });
  expect(audit()).toBeUndefined();
  lookup.pop();

  // A catch in the caller can resume after the lookup.
  const call = entry.pop()!;
  const caught = (body: NeutralInstr[]): NeutralInstr => ({
    op: "try_table",
    blockType,
    body,
    catches: [{ kind: "catch_all", depth: 0 }],
  });
  entry.push(caught([call]));
  expect(audit()).toBeUndefined();
  entry.pop();
  entry.push(call);

  // Discover a handler after visiting the exit, in another branch.
  lookup.push({ op: "if", blockType, then: [caught(fail)] });
  expect(audit()).toBeUndefined();
});

it("rejects a shared parent proof after alias effects or reassignment", () => {
  const { mod, entry, slots, audit } = parentAudit();
  expect(audit()).toEqual({ owner: 1, parent: 2 });
  for (const effect of [
    { op: "record.set", type: 1, field: OBJECT_FIELD.proto },
    { op: "record.set", type: 1, field: OBJECT_FIELD.flags },
    { op: "global.set", index: slots.state },
    { op: "function.call", type: 2 },
    { op: "return_call_indirect", typeIdx: 2, tableIdx: 0 },
  ] satisfies NeutralInstr[]) {
    mod.functions[2]!.body.push(effect);
    expect(audit()).toBeUndefined();
    mod.functions[2]!.body.pop();
  }
  const assignment: NeutralInstr[] = [entry.splice(7, 1)[0]!];
  entry.push({
    op: "if",
    blockType: { kind: "empty" },
    then: assignment,
    else: assignment,
  });
  expect(audit()).toBeUndefined();
});

it("keeps the optional scanner routes independent after warming the receiver", async () => {
  const subject =
    previewScanner +
    String.raw`
function exercise(row) {
  var scan = new Scanner();
  scan.next();
  scan.pos = 0;
  scan.trace = 0;
  scan.input = row === 1 || row === 4 ? "  ab" : "  (";
  if (row === 1 || row === 2 || row === 4) {
    Object.defineProperty(row === 4 ? methods : scan, "other", {get: function() {
      this.trace = this.trace * 10 + this.pos + this.start;
      return function(code) { this.result = +code + 101; };
    }});
  }
  if (row === 3 || row === 6) {
    Object.defineProperty(scan, "skip", {get: function() {
      this.trace = this.trace * 10 + 3;
      return methods.skip;
    }});
  }
  if (row === 5) Object.defineProperty(scan, "unit", {get: function() {
    this.trace = this.trace * 10 + 5;
    return methods.unit;
  }});
  if (row === 6) scan.context.preserve = true;
  if (row === 7) Object.defineProperty(methods, "other", {get: function() { throw 37; }});
  if (row >= 8) scan.input = "  $x";
  if (row === 9) scan.input = "  $";
  if (row === 10) scan.input = "  $2";
  if (row === 11) scan.input = "  $~a:";
  if (row === 12) scan.input = "  $π";
  if (row === 13) scan.symbol = function(){ this.result = 71; };
  if (row === 14) Object.defineProperty(scan, "symbol", {get: function(){
    this.trace++; this.input = "  $2"; return methods.symbol;
  }});
  if (row === 15) Object.defineProperty(methods, "symbol", {get: function(){
    this.trace++; throw 31 + this.trace + this.pos;
  }});
  if (row === 16) Object.defineProperty(scan.options, "version", {get: function(){
    scan.trace++; return 4;
  }});
  if (row === 17) Object.defineProperty(scan, "finish", {get: function(){
    this.trace++; kinds.comma = this.pos; return methods.finish;
  }});
  if (row === 18) Object.defineProperty(kinds, "comma", {get: function(){
    scan.trace++; return scan.pos;
  }});
  if (row === 19) {
    var original = String.prototype.charCodeAt;
    String.prototype.charCodeAt = function(i){
      scan.trace++; return original.call(this, i);
    };
  }
  try { scan.next(); }
  catch (error) { return +error; }
  return scan.result + 1000 * scan.pos + 10000 * scan.start + 100000 * scan.trace;
}
export { exercise };
`;
  const result = await compileFixture(
    subject,
    'import { exercise } from "./scanner.mjs"; export function execute(row: number): number { return +exercise(row); }',
  );
  expect(result.errors).toEqual([]);
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  const module = new WebAssembly.Module(result.binary as BufferSource);
  for (let row = 0; row < 20; row++) {
    const expected = runInNewContext(subject.replace("export { exercise };", `exercise(${row});`));
    const { exports } = new WebAssembly.Instance(module);
    (exports.__module_init as () => void)();
    expect((exports.execute as (row: number) => number)(row), "variant " + row).toBe(expected);
  }
}, 60_000);

it("forwards the word-edge proof only across live method data reads", async () => {
  const subject =
    scanner.replace(
      "methods.word = function() { this.trace = this.trace * 10 + 3; this.result = 100 + this.start; };",
      `methods.word = function() {
      var token = this.wordCore();
      this.result = token.length * 100 + this.pos;
    };
    methods.wordCore = function() {
      this.escaped = false;
      var word = "", first = true, chunkStart = this.pos;
      var version = this.options.version >= 6;
      while (this.pos < this.input.length) {
        var code = this.current();
        if (identifierStart(code, version)) {
          this.pos += code <= 65535 ? 1 : 2;
        } else if (code === 92) {
          this.escaped = true;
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
    };`,
    ) +
    `
    // Keep the fused reader reachable and use a large enough prototype
    // for the two guarded word calls to receive the same receiver view.
    methods.checkMethods = function() {
      return this.current && this.unit && this.dispatch && this.skip && this.other && this.input && this.options && this.context && this.next && this.finish && this.word && this.wordCore;
    };
    function read(value) { return value.tag; }
    read(new Number(1)); read(new Boolean(false)); read(new String("s"));
    ${Array.from({ length: 130 }, (_, i) => `methods.slot${i} = ${i};`).join("\n")}
    methods.through = function() { var input = this.input; return this.next(); };
    function exercise(row) {
      var scan = new Scanner();
      if (!scan.checkMethods()) throw 77;
      for (var warm = 0; warm < 2; warm++) {
        scan.through(); scan.pos = 0; scan.start = -1; scan.trace = 0; scan.result = 0;
      }
      scan.escaped = true;
      if (row === 1 || row === 2) {
        var key = row === 1 ? "word" : "wordCore";
        var original = methods[key];
        Object.defineProperty(scan, key, { get: function() {
          this.trace += 1;
          this.current = function() { return 63; };
          return original;
        }});
      }
      if (row === 3) scan.wordCore = function() { return "other"; };
      function readVersion() { scan.trace = scan.trace * 10 + 3; return 6; }
      if (row === 4) Object.defineProperty(scan.options, "version", { get: readVersion });
      if (row === 5 || row === 6) {
        var changed = row === 5 ? "word" : "wordCore";
        var method = methods[changed];
        Object.defineProperty(scan, changed, { get: function() {
          scan.trace = scan.trace * 10 + 1;
          Object.defineProperty(scan.options, "version", { get: readVersion });
          return method;
        }});
      }
      if (row === 7) { scan.options = scan; scan.version = 6; }
      if (row === 9 || row === 10) {
        var changed = row === 9 ? "word" : "wordCore";
        var method = methods[changed];
        Object.defineProperty(scan, changed, { get: function() {
          scan.trace = scan.trace * 10 + 3;
          scan.input = "xyz?";
          scan.pos = 1;
          return method;
        }});
      }
      if (row === 8) {
        var options = scan.options;
        Object.defineProperty(scan, "options", { get: function() {
          scan.trace = scan.trace * 10 + 2;
          return options;
        }});
      }
      if (row === 11) scan.input = "ab;";
      if (row === 12) scan.input = "abc;";
      if (row === 13) scan.input = "abcd";
      if (row === 14) scan.input = "abcde";
      if (row === 15) scan.input = "abé;";
      if (row === 16) scan.input = "abc😀;";
      if (row === 17) scan.input = "ab\\\\uz;";
      if (row === 18) scan.input = "<abcd;>".slice(1, 6);
      if (row === 19) { scan.input = "!abcd;"; scan.pos = 1; }
      if (row === 20 || row === 21) {
        var changed = row === 20 ? "word" : "wordCore";
        var method = methods[changed];
        Object.defineProperty(scan, changed, { get: function() {
          var position = this.pos;
          Object.defineProperty(this, "pos", {
            get: function() { return position; },
            set: function(value) { position = value; this.trace++; }
          });
          return method;
        }});
      }
      if (row === 22) scan.input = "a";
      if (row === 23) scan.input = "\\\\u";
      if (row === 24) scan.input = "aπ";
      scan.through();
      return scan.result + 1000 * scan.trace + (scan.escaped ? 10000 : 0);
    }
    export function checked(row) { return +exercise(row); }
  `;
  const driver =
    'import { checked } from "./scanner.mjs"; export function probe(row: number): number { return +checked(row); }';
  const emit = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileFixture(subject, driver);
    if (!result.success) throw new Error(JSON.stringify(result.errors));
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    expect(result.wat?.includes("source-objects:js.object.try-ascii-word-entry")).toBe(true);
    const mod = structuredClone(lastEmitted(emit));
    if (!mod) throw new Error("Missing compiled module");
    const leaf = mod.functions.find(({ name }) => name.endsWith("try-ascii-word-entry__views"));
    const body = leaf?.body[0];
    if (body?.op !== "block") throw new Error("Missing word entry");
    const proof = body.body.find((op, at, ops) => {
      const read = ops[at - 1];
      return op.op === "if" && read?.op === "local.get" && read.index === ASCII_WORD_ENTRY_METHOD_PROOF;
    });
    const hit = proof?.op === "if" && proof.then.find((op) => op.op === "if");
    if (!hit || hit.op !== "if" || !hit.else?.some((op) => op.op === "i32.add"))
      throw new Error("Missing forwarded cursor increment");
    hit.else.unshift(...counter(mod, "accepted"));
    const withoutExport = subject.replace("export function checked", "function checked");
    const wasm = new WebAssembly.Module(result.binary as BufferSource);
    const counted = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
    const run = (binary: WebAssembly.Module, row: number) => {
      const { exports } = new WebAssembly.Instance(binary);
      (exports.__module_init as () => void)();
      const actual = (exports.probe as (row: number) => number)(row);
      return { actual, exports };
    };
    let liveHits = 0;
    for (let row = 0; row < 25; row++) {
      const expected = runInNewContext(withoutExport + "\nchecked(" + row + ")");
      expect(run(wasm, row).actual, "variant " + row).toBe(expected);
      const { actual, exports } = run(counted, row);
      expect(actual, "counted variant " + row).toBe(expected);
      // Each instance ran the same warmup. Only the last scan differs.
      const hits = (exports.accepted as WebAssembly.Global).value;
      if (row === 0) liveHits = hits;
      if (row === 22 || row === 24) expect(hits).toBe(liveHits);
      if (row === 9 || row === 10 || row === 23) expect(hits).toBe(liveHits - 1);
      // The second getter returned the original method once (trace 3).
      // Only the fresh input and position yield "yz" with a final cursor of 3.
      if (row === 10) expect(actual).toBe(3203);
    }
  } finally {
    emit.mockRestore();
  }
}, 60_000);

it("uses the native string offset for flat inputs and materializes only non-flat token inputs", async () => {
  const subject =
    skipScanner +
    `
    var pad = "${"a".repeat(72)}";
    function join(a, b) { return a + b; }
    function run(row) {
      var scan = new Scanner();
      if (row === 0) scan.input = "  (";
      if (row === 1) scan.input = "prefix  (".slice(6);
      if (row === 2) scan.input = join("  (", pad);
      if (row === 3) scan.input = join("😀", pad);
      if (row === 4) {
        Object.defineProperty(scan, "input", {
          get: function() { this.trace++; return "  ("; }
        });
      }
      scan.next();
      return scan.result + 1000 * scan.pos + 10000 * scan.start + 100000 * scan.trace;
    }
  `;
  const emit = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileFixture(
      subject + "\nexport { run };",
      'import { run } from "./scanner.mjs"; export function test(row: number): number { return +run(row); }',
    );
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = structuredClone(lastEmitted(emit));
    if (!mod) throw new Error("Missing compiled module");
    const flatten = mod.functions.findIndex(({ name }) => name === "__str_flatten");
    const dispatch = mod.functions.find(({ name }) => name.includes("source-objects:js.object.try-ascii-token-region"));
    const guard = dispatch?.body[0];
    const conditional =
      guard?.op === "block" &&
      guard.body.find(
        (op) =>
          op.op === "if" &&
          op.then.some((step) => step.op === "call" && physicalFunctionIndex(mod, step.funcIdx) === flatten),
      );
    if (!conditional || conditional.op !== "if" || conditional.else)
      throw new Error("Missing conditional dispatch flatten");
    conditional.then.unshift(...counter(mod, "nonFlat"));
    conditional.else = counter(mod, "flat");
    const instrumented = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
    const expected = runInNewContext(subject + "\nrun") as (row: number) => number;
    const counts = [
      [1, 0],
      [1, 0],
      [0, 1],
      [0, 1],
      [0, 0],
    ];
    for (const [row, [flat, nonFlat]] of counts.entries()) {
      const { exports } = new WebAssembly.Instance(instrumented);
      (exports.__module_init as () => void)();
      expect((exports.test as (row: number) => number)(row), "variant " + row).toBe(expected(row));
      expect((exports.flat as WebAssembly.Global).value, "flat " + row).toBe(flat);
      expect((exports.nonFlat as WebAssembly.Global).value, "non-flat " + row).toBe(nonFlat);
    }
  } finally {
    emit.mockRestore();
  }
}, 60_000);
