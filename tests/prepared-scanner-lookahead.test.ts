// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { planScannerLookahead } from "../src/ir/analysis/scanner-lookahead.js";
import { ts } from "../src/ts-api.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { compileFixture } from "./helpers/prepared-ascii-scanner.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

function plan(body: string) {
  const file = ts.createSourceFile("lookahead.ts", `function scan() { ${body} }`, ts.ScriptTarget.Latest, true);
  return planScannerLookahead((file.statements[0] as ts.FunctionDeclaration).body!.statements);
}

it("selects only ordinary source reads across an effect-free deciding branch", () => {
  const first = "var a = this.buffer.charCodeAt(this.cursor + 1);";
  const second = "var b = this.buffer.charCodeAt(this.cursor + 2);";
  expect(plan(first + "if (a >= 48 && a <= 57) return this.read();" + second)).toMatchObject({
    first: { input: "buffer", position: "cursor", offset: 1 },
    second: { input: "buffer", position: "cursor", offset: 2 },
  });
  for (const body of [
    first + "if (a >= 48 && this.observe()) return 1;" + second,
    first + "if (a >= 48) this.observe();" + second,
    first + "var action = this.finish;" + second,
    first + "var b = this.other.charCodeAt(this.cursor + 2);",
    first + "var b = this.buffer.charCodeAt(this.#cursor + 2);",
    first + "var b: number = this.buffer.charCodeAt(this.cursor + 2);",
    first + "using b = this.buffer.charCodeAt(this.cursor + 2);",
    first + "await using b = this.buffer.charCodeAt(this.cursor + 2);",
    "var a = this.#buffer.charCodeAt(this.cursor + 1);" + second,
  ])
    expect(plan(body)).toBeUndefined();
});

const variants = [
  "",
  "s.buffer='a';",
  "s.buffer='a1';",
  "s.buffer='a\\uffff\\uffff';",
  "s.buffer='a\\u0123\\ud800';",
  "s.cursor=-1;",
  "s.cursor=0.5;",
  "s.cursor='0';",
  "Object.defineProperty(s,'cursor',{get:function(){trace=trace*10+1;return 0;}});",
  "Object.defineProperty(s,'buffer',{get:function(){trace=trace*10+2;return 'a12';}});",
  "String.prototype.charCodeAt=function(i){trace=trace*10+3;return i+21;};",
  "Object.defineProperty(String.prototype,'charCodeAt',{get:function(){trace=trace*10+4;return original;}});",
  "Object.defineProperty(String.prototype,'charCodeAt',{get:function(){trace=trace*10+5;s.cursor=1;return original;}});",
  "Object.defineProperty(String.prototype,'charCodeAt',{get:function(){trace=trace*10+6;throw 71;}});",
  "s.buffer=new String('abc');",
  "String.prototype.charCodeAt=function(i){trace=trace*10+7;return 'v'+i;};",
];

const program = `
var trace=0;
var original=String.prototype.charCodeAt;
var Reader=function() { this.buffer='a.b'; this.cursor=0; };
var methods=Reader.prototype;
methods.peek=function() {
  var first=this.buffer.charCodeAt(this.cursor+1);
  if(first>=48 && first<=57) { return 800000+first; }
  var second=this.buffer.charCodeAt(this.cursor+2);
  return first===first && second===second ? 65536*first+second : first===first ? first : -1;
};
function probe(row) {
  var s=new Reader(), value=0;
  ${variants.map((variant, i) => `if(row===${i}){${variant}}`).join("\n")}
  try { value=s.peek(); } catch(e) { value=typeof e==='number' ? e : -17; }
  return value+':'+trace;
}
`;

it("shares two lookahead reads on a hit and preserves observable method order and EOF", async () => {
  const names = variants.map((_, i) => `row${i}`);
  const checks = names.map((name, i) => {
    const expected = runInNewContext('"use strict";\n' + program + `probe(${i});`);
    return `export function ${name}() { return +(probe(${i}) === ${JSON.stringify(expected)}); }`;
  });
  const driver =
    `import { ${names.join(", ")} } from "./scanner.mjs";\n` +
    names.map((name, i) => `export function run${i}(): number { return +${name}(); }`).join("\n");
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileFixture(program + checks.join("\n"), driver);
    if (!result.success) throw new Error(JSON.stringify(result.errors));
    const mod = structuredClone(spy.mock.calls.at(-1)![0]);
    const helper = mod.functions.find(({ name }) => name.endsWith(":js.object.try-scanner-lookahead"));
    if (!helper) throw new Error("Missing selected lookahead");
    const hit = counter(mod, "lookaheadHits");
    let found = false;
    walkInstructionDag(helper.body, (op) => {
      if (op.op !== "block" || op.body.at(-1)?.op !== "return") return;
      op.body.splice(-1, 0, ...hit);
      found = true;
    });
    expect(found).toBe(true);
    const wasm = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
    for (const [i] of variants.entries()) {
      const { exports } = new WebAssembly.Instance(wasm);
      (exports.__module_init as () => void)();
      expect((exports[`run${i}`] as () => number)()).toBe(1);
      const hits = (exports.lookaheadHits as WebAssembly.Global).value as number;
      if (i === 0 || i === 4) expect(hits).toBe(1);
      if ([1, 2, 5, 6, 8, 9, 10, 11, 12, 13, 14, 15].includes(i)) expect(hits).toBe(0);
    }
    // A hit must replace both original calls, not merely compute a live
    // but unused pair. Trap both native routes to the source builtin.
    const original = mod.functions.filter(
      ({ name }) =>
        name.endsWith(":js.object.string-char-code-at") || name.endsWith(":%String.prototype.charCodeAt%:algorithm"),
    );
    expect(original).toHaveLength(2);
    for (const fn of original) fn.body.unshift({ op: "unreachable" });
    const trapped = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
    const { exports } = new WebAssembly.Instance(trapped);
    (exports.__module_init as () => void)();
    expect((exports.run0 as () => number)()).toBe(1);
    expect((exports.run4 as () => number)()).toBe(1);
    expect(() => (exports.run2 as () => number)()).toThrow(WebAssembly.RuntimeError);
  } finally {
    spy.mockRestore();
  }
}, 180_000);
