// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { literalDynamicCodeTexts } from "../src/ir/eval/literal-dynamic-code.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const source = `var params = "x,y";
var body = "return " + "x+y;";
try { var f = new Function(params, body); } catch (e) { throw e; }
body = "return 99";
var out = f(3, 4) + "|" + f.length;`;

it("keeps the original parameters and body when the binding changes after construction", async () => {
  expect(literalDynamicCodeTexts("test.js", source)).toEqual([]);
  expect(literalDynamicCodeTexts("test.js", source, true)).toHaveLength(1);
  await agreesWithNode(source, true, runnerOptions());
}, 180000);

it.each([
  'var b = "return 1"; b = "return 2"; Function(b);',
  'var b = "return 1"; this.b = "return 2"; Function(b);',
  'var b = "return 1"; change(); Function(b);',
  'var b = "return 1"; var other = change(); Function(b);',
  'var b = "return 1"; try { Function(b); let b; } catch (e) {}',
  'var b = "return 1"; function test(b) { return Function(b); }',
  'var b = "return 1"; with (obj) { Function(b); }',
  'var b = "return 1"; Function(change(), b);',
  'var b = "return 1"; var f = (change(), Function(b));',
  'var b = "return 1"; while (cond) Function(b);',
  'var b = "return 1"; var b = other; Function(b);',
  'var Infinity = "return 1"; Function(Infinity);',
  'Function(b); var b = "return 1";',
])("compares an unproven string with the argument when %s runs", (text) => {
  // (#9563) A trial run of the program may offer candidates, which have the arguments they are compared by.
  expect(literalDynamicCodeTexts("test.js", text, true).filter(({ pieces }) => !pieces)).toEqual([]);
});

it("resolves the most recent direct declaration and refuses a shadowed constructor", () => {
  const rows = literalDynamicCodeTexts("test.js", 'var b = "return 1", b = "return 2"; Function(b);', true);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.text).toContain("return 2");
  expect(literalDynamicCodeTexts("test.js", 'var b = "return 1"; Function(b); function Function() {}', true)).toEqual(
    [],
  );
});
