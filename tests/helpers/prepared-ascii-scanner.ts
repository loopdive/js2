// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { planAsciiTokenRegion } from "../../src/ir/analysis/ascii-prefix-loop.js";
import { ts } from "../../src/ts-api.js";
import { compileMultiAfterRpc } from "./prepared-compile-after-rpc.js";

export const scanner = String.raw`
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
/** @type {any} */ var kinds = { end: 0, paren: 41, semi: 61, comma: 47 };
methods.other = function(code) {
  switch (code) {
    case 33: ++this.pos; return this.finish(kinds.length);
    case 40: ++this.pos; return this.finish(kinds.paren);
    case 44: ++this.pos; return this.finish(kinds.comma);
    case 59: ++this.pos; return this.finish(kinds.semi);
  }
  this.trace = this.trace * 10 + 4;
  this.result = (code !== code ? -1 : code) + this.start;
};
methods.dispatch = function(code) {
  if (identifierStart(code, this.options.version >= 6) || code === 92) return this.word();
  return this.other(code);
};

methods.skip = function() {};
methods.finish = function(kind) {
  if (kind === 0) { this.result = 101; return 113; }
  this.result = kind + this.pos;
};

methods.next = function() {
  var context = this.context;
  this.skip();
  this.start = this.pos;
  if (this.options.locations) { this.trace = this.trace * 10 + 7; }
  if (this.pos >= this.input.length) return this.finish(kinds.end);
  if (context.override) return context.override(this);
  else this.dispatch(this.current());
};
`;

export function regionPlans(file: ts.SourceFile) {
  const regions: NonNullable<ReturnType<typeof planAsciiTokenRegion>>[] = [];
  function visit(node: ts.Node) {
    if (ts.isBlock(node) && ts.isFunctionExpression(node.parent)) {
      const plan = planAsciiTokenRegion(node);
      if (plan) regions.push(plan);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return regions;
}

export function compileFixture(subject: string, driver: string) {
  return compileMultiAfterRpc({ "scanner.mjs": subject, "driver.ts": driver }, "driver.ts", {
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
}
