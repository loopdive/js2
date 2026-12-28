// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The source bound applies before IR lowering. The loader graph tests (#8815)
// compare generated modules with Node and import-free standalone Wasm.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { jsonLoader } from "../src/cjs-module-loader.ts";
import { ts } from "../src/ts-api.ts";

const modifiedGlobals = `
  const fail = () => { throw Error("user code ran"); };
  JSON.parse = Array.prototype.concat = Array.prototype[Symbol.iterator] = fail;
  Object.defineProperty(Array.prototype, "256", { set: fail });
  Object.defineProperty(Array.prototype, "512", { get: fail });
  Object.defineProperty(Array.prototype, "16384", { set: fail });
  Object.defineProperty = fail;
`;

function loader(source: string, setup = modifiedGlobals) {
  return runInNewContext(`"use strict"; ${setup} ${source.replace(/^export function/m, "function")}\n__cjs_load`);
}

function literalSizes(fn: ts.FunctionDeclaration) {
  let entries = 0;
  let reserved = 0;
  function visit(node: ts.Node) {
    if (ts.isArrayLiteralExpression(node)) {
      if (node.elements.every((item) => item.kind === ts.SyntaxKind.NullKeyword)) reserved += node.elements.length;
      else entries += node.elements.length;
    }
    if (ts.isObjectLiteralExpression(node)) entries += node.properties.length;
    ts.forEachChild(node, visit);
  }
  visit(fn);
  const writes = fn.body!.statements.filter(ts.isExpressionStatement).length;
  return { entries, reserved, writes };
}

describe("#10275 CommonJS JSON initializers", () => {
  it.each([
    ["one more row than the limit", Array(257).fill(Array(256).fill(1))],
    ["no individual container over the limit", Array(256).fill({ data: Array(256).fill(2) })],
    ["more than 256 groups", Array(65537).fill(3)],
    ["nested tables", { tables: [Array(513).fill({ range: [0, 1] })] }],
  ])("limits nested entries and destination reservations per function with %s", (_label, data) => {
    const text = JSON.stringify(data);
    const source = jsonLoader(text);
    const program = ts.createSourceFile("table.js", source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
    const counts = program.statements.filter(ts.isFunctionDeclaration).map(literalSizes);
    expect(counts.length).toBeGreaterThan(1);
    expect(Math.max(...counts.map((count) => count.entries))).toBeLessThanOrEqual(256);
    expect(Math.max(...counts.map((count) => count.writes))).toBeLessThanOrEqual(256);
    expect(Math.max(...counts.map((count) => count.reserved))).toBeLessThanOrEqual(16384);
    expect(JSON.stringify(loader(source)())).toBe(text);
  });

  it("limits deep literals and ignores the discarded value of a duplicate key", () => {
    const depth = 4096;
    const nested = "[".repeat(depth) + '{"__proto__":7}' + "]".repeat(depth);
    const source = jsonLoader(`{"a":${nested},"b":${JSON.stringify(Array(513).fill("discard"))},"b":-0}`);
    expect(source).not.toContain("discard");
    const result = loader(source)();
    let node = result.a;
    for (let i = 0; i < depth; i++) node = node[0];
    expect(Object.hasOwn(node, "__proto__")).toBe(true);
    expect(node.__proto__).toBe(7);
    expect(Object.is(result.b, -0)).toBe(true);
  });

  it("strips only a leading byte order mark and defers invalid JSON errors", () => {
    expect(loader(jsonLoader("\uFEFF 7\n"))()).toBe(7);
    const invalid = loader(jsonLoader("\u00A0 7"), "");
    expect(() => invalid()).toThrow();
  });

  it("makes fresh rows and own data keys without using replaceable builtins", () => {
    const rows = Array(513).fill([1, "same contents"]);
    const text = String.raw`{"rows":${JSON.stringify(rows)},"extra":[-0,1e999,-1e999,{"\u005f_proto__":1,"__proto__":2}]}`;
    const load = loader(jsonLoader(text));
    const result = load();
    expect(load()).toBe(result);
    expect(result.rows[0]).not.toBe(result.rows[512]);
    expect(structuredClone(result)).toEqual(JSON.parse(text));
    expect(Object.hasOwn(result.extra[3], "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(result.extra[3])).toBe(Object.getPrototypeOf(result));
  });
});
