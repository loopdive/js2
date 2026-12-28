// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { ts } from "../src/ts-api.js";
import { asciiPrefixMethodIdentity, planAsciiTokenRegion } from "../src/ir/analysis/ascii-prefix-loop.js";

const source = `
export var a = {}, catalog = {};
function lead(u, wide){ if (u < 128) return u >= 65 && u <= 90; return false; }
a.unit = function(i) {
  var u = this.text.charCodeAt(i);
  if (u <= 0xd7ff || u >= 0xdc00) return u;
  var lo = this.text.charCodeAt(i + 1);
  return lo <= 0xdbff || lo >= 0xe000 ? u : (u << 10) + lo - 0x35fdc00;
};
a.at = function(){return this.unit(this.index)};
a.start = function(){
  var context = this.context;
  this.ignore();
  this.mark = this.index;
  if (this.settings.locations) { this.loc(); }
  if (this.index >= this.text.length) return this.emit(catalog.eof);
  if (context.custom) return context.custom(this);
  else this.route(this.at());
};
a.route = function(c) {
 if (lead(c, this.settings.level >= 9) || c === 92) return this.name();
 return this.rest(c);
};
a.rest = function(c){
 switch(c) {
   case 36: return this.prefix();
   case 43: ++this.index; return this.emit(catalog.plus);
 }
};
a.prefix = function(){
 var b = this.text.charCodeAt(this.index + 1);
 if (b >= 50 && b <= 59) return this.number();
 var t = this.text.charCodeAt(this.index + 3);
 if (this.settings.level >= 4 && b === 126 && t === 58) return this.alternative();
 else { ++this.index; return this.emit(catalog.single); }
};`;

function plan(program: string) {
  const file = ts.createSourceFile("text.mjs", program, ts.ScriptTarget.Latest, true);
  let preview: ReturnType<typeof planAsciiTokenRegion>;
  function visit(node: ts.Node) {
    if (ts.isFunctionExpression(node)) preview ??= planAsciiTokenRegion(node.body);
    ts.forEachChild(node, visit);
  }
  visit(file);
  expect(preview?.punctuation?.keys.some(({ code }) => code === 43)).toBe(true);
  const candidate = preview?.punctuation?.preview;
  if (candidate) {
    const assignment = file.statements.at(-1)!;
    if (!ts.isExpressionStatement(assignment) || !ts.isBinaryExpression(assignment.expression))
      throw Error("missing target");
    expect(asciiPrefixMethodIdentity(assignment.expression.right)).toBe(candidate.source);
  }
  return candidate;
}
it("derives terminal masks independently of names, code points and option thresholds", () => {
  const candidate = plan(source);
  expect(candidate?.method).toBe("prefix");
  expect(candidate?.code).toBe(36);
  for (let c = 0; c < 128; c++)
    expect((candidate!.accept[c >>> 5]! >>> (c & 31)) & 1).toBe(Number(c !== 126 && (c < 50 || c > 59)));
});
it("declines observable reads, rebindings, changed receivers and different exits", () => {
  for (const [a, b] of [
    ["this.settings.level >= 4", "this.other.level >= 4"],
    ["this.settings.level >= 4", "this.settings.live >= 4"],
    ["this.settings.level >= 4", "this.notify()"],
    ["this.index + 3", "++this.index"],
    ["var t =", "this.hook(); var t ="],
    ["var t =", "var catalog = {}; var t ="],
    ["b >= 50", "this.text.charCodeAt(b) >= 50"],
    ["var t = this.text", "var t = this.replacement"],
    ["return this.emit(catalog.single)", "return this.accept(catalog.single)"],
    ["return this.prefix()", "return this.prefix(this.index)"],
    ["case 36:", "case 36: break; case 36:"],
  ] as const)
    expect(plan(source.replace(a, b)), b).toBeUndefined();
});
