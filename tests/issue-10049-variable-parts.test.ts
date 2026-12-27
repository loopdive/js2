// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10049: a local that code uses for one thing after another has parts, each with values of its own. */
import { describe, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { onlyModule } from "../src/ir/analysis/object-flow/program-modules.js";
import { indexSources } from "../src/ir/analysis/object-flow/source-index.js";
import { isAssignmentOperator } from "../src/shared/binding-writes.js";
import { ts } from "../src/ts-api.js";
import { randomFunction, randomProgram, readsOf, seeded } from "./helpers/random-local.js";
import { check, engineAnswerOf, run } from "./helpers/sealed-programs.js";

function indexed(text: string) {
  const { sourceFile, checker } = analyzeSource(text, "local.js", { allowJs: true });
  const names: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === "r") names.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  const declaration = names.find(({ parent }) => ts.isVariableDeclaration(parent) || ts.isParameter(parent))!.parent;
  const index = indexSources(sourceFile, checker, true, onlyModule(sourceFile), {
    isAudit: false,
    runsDynamicCode: true,
  });
  const symbol = checker.getSymbolAtLocation((declaration as ts.VariableDeclaration).name)!;
  const [first] = index.parts.all.get(symbol) ?? [];
  const partOf = (name: ts.Identifier) => index.parts.of.get(name);
  return { names, declaration, index, first, partOf, count: index.parts.all.get(symbol)?.length ?? 1 };
}

/** The part of each name in `text` that means `r`, by a letter, in the order of the text. */
function letters(text: string): string {
  const { names, partOf } = indexed(text);
  const parts = [...new Set(names.map(partOf))];
  return names.map((name) => "abcdefgh"[parts.indexOf(partOf(name))]).join("");
}

/** The number that the store through `name` gives: the last one of its value. */
function storeNumber(name: ts.Identifier): number {
  const valueIn = (node: ts.Node): ts.Node | undefined => {
    if (ts.isShorthandPropertyAssignment(node)) return node.objectAssignmentInitializer;
    if (ts.isForOfStatement(node)) return node.expression;
    return ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind) ? node.right : undefined;
  };
  const store = ts.findAncestor(name, (node) => valueIn(node) !== undefined)!;
  return Number(/(\d+)\D*$/.exec(valueIn(store)!.getText())![1]);
}

describe("#10049 parts of a variable", () => {
  it.each([
    ["one use after another", "function f(r) { g(r); r = 1; g(r); r = {}; g(r); }", "aabbcc"],
    ["a counter and then an object", "function f() { for (var r = 0; r < 3; r++) g(r); r = {}; g(r); }", "aaaabb"],
    ["branches that meet", "function f(r) { if (g()) r = 1; else r = 2; g(r); r = 3; g(r); }", "abbbcc"],
    ["a branch that leaves", "function f(r) { if (g()) { r = 1; return r; } g(r); }", "abba"],
    ["a loop whose turns do not share", "function f() { var r; for (;;) { r = 1; g(r); r = {}; g(r); } }", "abbcc"],
    ["a loop whose turns do", "function f(r) { for (;;) { g(r); r = 1; g(r); r = {}; } }", "aabba"],
    [
      "a turn that ends early",
      "function f(r) { while (g(r)) { r = 1; if (g()) continue; r = 2; g(r); r = 3; } }",
      "aaabba",
    ],
    [
      "`finally` before the next turn",
      "function f(r) { while (g(r)) { try { if (g()) continue; } finally { r = 1; } r = 2; } }",
      "aaaa",
    ],
    ["a value before the keys", "function f() { for (var r = 1 in g()) return; g(r); r = 2; g(r); }", "aabb"],
    ["a default that may not run", "function f(r, a = (r = 5)) { g(r); }", "aaa"],
    ["a default in a pattern", "function f(r) { var a; [a = (r = 5)] = g(); g(r); }", "aaa"],
    ["a store that reads", "function f(r) { r += (r = 1); g(r); }", "aaba"],
    ["`var` in `catch`", "function f() { var r = 5; try { g(); } catch (r) { var r = 1; } g(r); }", "aaaa"],
    ["a function that uses it", "function f(r) { g(r); r = 1; g(() => r); }", "aaaa"],
    ["`arguments`", "function f(r) { g(r); r = 1; arguments[0] = 2; g(r); }", "aaaa"],
    ["direct eval", "function f(r) { g(r); r = 1; eval('r'); g(r); }", "aaaa"],
  ])("are told apart with %s", (_, text, expected) => expect(letters(text)).toBe(expected));

  it.each([
    ["var r; r = 1; g(r);", false],
    ["var r; if (g()) r = 1; g(r);", true],
    ["var r; do { if (g()) break; r = 1; } while (g()); g(r);", true],
    ["var r; for (;;) { r = 1; if (g()) break; } g(r);", false],
    ["var r; r = 1; g(() => r);", false],
    ["var r, a; [a = (r = 5)] = g(); g(r);", true],
    ["var r; try { g(); } catch (r) { var r = 5; } g(r);", true],
    ["h(); var r; r = 1; function h() { g(r); }", true],
  ])("tell whether `undefined` is seen in %s", (body, isSeen) => {
    const { index, declaration } = indexed(`function f() { ${body} }`);
    expect(index.startsUndefined(declaration as ts.VariableDeclaration)).toBe(isSeen);
  });

  it("hold every store that a read finds, in random functions", () => {
    let several = 0;
    for (let seed = 1; seed <= 500; seed++) {
      const kind = (["parameter", "var", "let"] as const)[seed % 3]!;
      const text = randomFunction(seeded(seed), kind, seed % 4 === 0);
      const { names, declaration, index, first, partOf, count } = indexed(text);
      if (count > 1) several++;
      const isRead = (name: ts.Identifier) => /see\(\d+, $/.test(text.slice(0, name.getStart()));
      const reads = new Map(
        names.filter(isRead).map((name) => [Number(/(\d+), $/.exec(text.slice(0, name.getStart()))![1]), name]),
      );
      const stores = new Map(
        names.filter((name) => !isRead(name) && name.parent !== declaration).map((name) => [storeNumber(name), name]),
      );
      const isAlwaysStored = kind !== "parameter" && !index.startsUndefined(declaration as ts.VariableDeclaration);
      for (let run = 0; run < 12; run++)
        for (const [read, store] of readsOf(text, seeded(seed * 100 + run))) {
          const found = Number.isNaN(store) ? first : partOf(stores.get(store)!);
          if (partOf(reads.get(read)!) !== found) expect.fail(`seed ${seed}: read ${read} finds ${store}\n${text}`);
          if (Number.isNaN(store) && isAlwaysStored) expect.fail(`seed ${seed}: read ${read} finds nothing\n${text}`);
        }
    }
    expect(several).toBeGreaterThan(100);
  });
});

describe("#10049 programs whose variables change their use", { timeout: 120_000 }, () => {
  it("get layouts for the objects that a reused variable holds", async () => {
    await check(
      `function V(x, y) { this.x = x; this.y = y; }
      V.prototype.dot = function (o) { return this.x * o.x + this.y * o.y; };
      function test() {
        var list = {}, sum = 0;
        for (var r = 0; r < 4; r++) list[r] = r * 2;
        r = new V(1, 2);
        for (var i = 0; i < 4; i++) sum += list[i];
        sum += r.dot(r);
        r = "x";
        return sum + r;
      }`,
      ["V"],
    );
  });

  it("take each value in the order of evaluation", async () => {
    await check(
      `function V(x) { this.x = x; }
      V.prototype.get = function () { return this.x; };
      function given(r, a = (r = 5)) { return r.x; }
      function added() { var r = "a"; r += (r = 1); return r; }
      function grown() { var r = "k"; r += (r = 2, "z"); return r + r.length; }
      function wrapped() { var r = 5; (r) = (r = 3, new V(4)); return r.x; }
      function short() { var r = 5; ({ r = (r = 3, new V(4)) } = {}); return r.x; }
      function nested() { var r = "a"; var [[q = r.x] = (r = new V(4), [])] = []; return q; }
      function keyed() { var r = 2; var { a: { [r.get()]: q } = (r = new V(3), { 3: "yes" }) } = {}; return q; }
      function kept() { var r = 5; try { throw 1; } catch (r) { var r = "x"; } return r + 1; }
      function test() { return [given(new V(1), 2), added(), grown(), wrapped(), short(), nested(), keyed(), kept()].join(); }`,
      ["V"],
    );
  });

  // `m.p` is null in every call, so nothing gets past the read of its `x`.
  it.each([
    ["a store", "function f(m) { var q = m.p, r = new V(1); g(r); r = q.x * 2 - 1; return r ? 1 : 0; }"],
    ["one of two stores", "function f(m) { var r; if (m.p) r = m.p.x * 2; if (r) r = new V(1); return r ? r.x : 0; }"],
    ["a result", "function f(m) { try { return m.p.x * 2; } catch (error) { return error.name; } }"],
  ])("compile %s that never gets a value", async (_, f) => {
    await check(
      `function V(x) { this.x = x; }
      function M() { this.p = null; }
      ${f}
      function g(v) { return v.x; }
      function test() { try { return f(new M()) + g(new V(2)); } catch (error) { return error.name + g(new V(3)); } }`,
      ["M", "V"],
    );
  });

  it.each([1, 2, 3])("do what the engine does, random program %i", async (seed) => {
    const program = randomProgram(seed, 8);
    expect((await run(program)).answer).toBe(engineAnswerOf(program));
  });
});
