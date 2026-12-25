// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { outlineCursorSliceMisses } from "../src/backend/wasmgc/program/outline-cursor-slice-miss.js";
import type { ValType } from "../src/ir/types.js";
import { planCursorSliceAdvance } from "../src/ir/strings/cursor-slice-advance.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileFixture } from "./helpers/prepared-ascii-scanner.js";
import { compileDeferredModule } from "./helpers/prepared-node-agreement.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { neutralModule } from "./helpers/neutral-programs.js";

const method = `
function consume(kind, amount) {
  var text = this.source.slice(this.cursor, this.cursor + amount);
  this.cursor += amount;
  return this.finish(kind, text);
}
`;

it("selects only the same private slice, cursor, step and original finish operand", () => {
  function plan(code: string) {
    const file = ts.createSourceFile("cursor.mjs", code, ts.ScriptTarget.Latest, true);
    const fn = file.statements[0];
    if (!fn || !ts.isFunctionDeclaration(fn)) throw new Error("Missing cursor fixture");
    return planCursorSliceAdvance(fn.body!.statements);
  }
  expect(plan(method)).toBeDefined();
  expect(plan(method.replace("this.cursor += amount", "this.cursor += 1"))).toBeUndefined();
  expect(plan(method.replace("this.cursor + amount", "this.other + amount"))).toBeUndefined();
  expect(plan(method.replace("consume(kind, amount)", "consume(kind, amount, text)"))).toBeUndefined();
  expect(plan(method.replace("var text", "let text"))).toBeUndefined();
  expect(plan(method.replace("kind, text", "kind, text + 1"))).toBeUndefined();
  expect(plan(method.replace("this.source.slice", "this.cursor.slice"))).toBeUndefined();
});

const subject = String.raw`
var Cursor = function() { this.source = "abcdef"; this.cursor = 1; this.trace = 0; };
Cursor.prototype.consume = function(kind, amount) {
  var text = this.source.slice(this.cursor, this.cursor + amount);
  this.cursor += amount;
  return this.finish(kind, text);
};
Cursor.prototype.finish = function(kind, text) {
  return kind + 100 * text.length + 10 * this.cursor + this.trace * 1000;
};
function witness(row) {
  /** @type {any} */ var reader = new Cursor();
  reader.amount = 2;
  if (row === 1) Object.defineProperty(reader, "finish", {get: function() {
    this.trace = this.cursor;
    return Cursor.prototype.finish;
  }});
  if (row === 2) Object.defineProperty(reader, "source", {get: function() {
    this.trace += 2; this.cursor = 2; return "abcdef";
  }});
  if (row === 3) Object.defineProperty(reader, "cursor", {writable: false});
  if (row === 4) reader.amount = 0;
  if (row === 5) reader.amount = 8;
  try { return reader.consume(7, reader.amount); }
  catch (error) { if (error instanceof TypeError) return 87; throw error; }
}
`;

it("keeps method lookup after commit and resumes either source operation once on a miss", async () => {
  const count = 6;
  const names = Array.from({ length: count }, (_, row) => "row" + row);
  const source =
    subject + names.map((name, row) => `export function ${name}() { return +witness(${row}); }`).join("\n");
  const driver =
    `import { ${names.join(", ")} } from "./scanner.mjs";\n` +
    names.map((name, row) => `export function run${row}(): number { return +${name}(); }`).join("\n");
  const result = await compileFixture(source, driver);
  expect(result.errors).toEqual([]);
  expect(requiredPreparedEmission(result)?.target).toBe("standalone");
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  const functions = result.wat!.split(/^ +\(func /m).slice(1);
  const probe = functions.find((fn) =>
    fn.split("\n", 1)[0]?.includes("source-objects:js.object.try-cursor-slice-advance"),
  );
  expect(probe).toBeDefined();
  expect(probe).toContain("ref.i31");
  expect(probe!.match(/struct\.set/g)).toHaveLength(1);
  const wasm = new WebAssembly.Module(result.binary as BufferSource);
  for (let row = 0; row < count; row++) {
    const expected = runInNewContext('"use strict";\n' + subject + `\nwitness(${row});`);
    const { exports } = new WebAssembly.Instance(wasm);
    (exports.__module_init as () => void)();
    expect((exports["run" + row] as () => number)(), "variant " + row).toBe(expected);
  }
}, 60_000);

it.each(["wasmgc", "linear"] as const)(
  "compiles a program that slices nowhere else (%s)",
  async (backend) => {
    const source = `
    function Parser(input) { this.input = input; this.pos = 0; this.value = null; }
    Parser.prototype.finishOp = function(type, size) {
      var str = this.input.slice(this.pos, this.pos + size);
      this.pos += size;
      return this.finishToken(type, str);
    };
    Parser.prototype.finishToken = function(type, value) { this.value = value; return type; };
    export function run(size: number): number {
      var p: any = new Parser("a+b");
      p.finishOp(1, size);
      return p.value.length * 10 + p.pos;
    }`;
    const { binary } = await compileDeferredModule(source, laneOptions(backend));
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
    (exports.__module_init as () => void)();
    expect((exports.run as (size: number) => number)(2)).toBe(22);
  },
  60_000,
);

it("moves only the checked miss and rejects local live-outs and escaping branches", () => {
  const carrier: ValType = { kind: "anyref" };
  const mod = neutralModule();
  mod.types.push({ kind: "func", params: [carrier], results: [carrier] });
  const nop: NeutralInstr = { op: "nop" };
  const miss: NeutralInstr[] = [
    ...Array<NeutralInstr>(80).fill(nop),
    { op: "local.get", index: 0 },
    { op: "local.tee", index: 2 },
  ];
  const branch: NeutralInstr = {
    op: "if",
    blockType: { kind: "val", type: carrier },
    then: miss,
    else: [{ op: "local.get", index: 1 }],
  };
  const body: NeutralInstr[] = [
    { op: "local.get", index: 0 },
    { op: "call", funcIdx: 0 },
    { op: "local.set", index: 1 },
    { op: "local.get", index: 1 },
    { op: "object.is_null" },
    branch,
    { op: "local.tee", index: 2 },
    { op: "drop" },
    { op: "local.get", index: 2 },
  ];
  const caller = {
    name: "method",
    typeIdx: 0,
    exported: false,
    locals: [
      { name: "slice", type: carrier },
      { name: "scratch", type: carrier },
    ],
    body,
  };
  mod.functions.push(
    { name: "probe", typeIdx: 0, exported: false, locals: [], body: [{ op: "object.null", type: COMPARABLE_OBJECT }] },
    caller,
  );
  expect(outlineCursorSliceMisses(mod, undefined)).toBe(mod);
  const split = outlineCursorSliceMisses(mod, 0);
  expect(split.functions[2]!.name).toBe("__module_cold_chunk_cursor_slice_1");
  expect(split.functions[2]!.body.slice(-2)).toEqual([
    { op: "local.get", index: 0 },
    { op: "local.tee", index: 1 },
  ]);
  expect(split.functions[1]!.body.slice(5)).toEqual([
    {
      ...branch,
      then: [
        { op: "local.get", index: 0 },
        { op: "call", funcIdx: 2 },
      ],
    },
    ...body.slice(6),
  ]);
  caller.body = [...body.slice(0, 6), { op: "drop" }, { op: "local.get", index: 2 }];
  expect(outlineCursorSliceMisses(mod, 0)).toBe(mod);
  caller.body = body;
  miss.push({ op: "br", depth: 0 });
  expect(outlineCursorSliceMisses(mod, 0)).toBe(mod);
});
