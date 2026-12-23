// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8467) A standalone program's checker sees ECMAScript's globals and `console`, not the DOM's: a script's own `length`,
// `open` or `parent` has the program's type, and a DOM name it does not declare is unresolvable.
import { afterEach, describe, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

describe("a name the DOM library declares is the program's own", () => {
  it.each([
    [
      "variables of another type",
      'var length = "ab"; var parent = [1]; function* g() { yield 7; } let closed = g(); var status = { a: 1 }; var out = [length + 1, parent[0], closed.next().value, status.a].join();',
    ],
    [
      "functions",
      "function open(x) { return x + 1; } function stop() { return open(1); } var toString = function () { return 5; }; var out = [stop(), toString()].join();",
    ],
    [
      "the host names a test harness declares",
      "var $262 = { tag: 4 }; var print = function (x) { return x + $262.tag; }; function window() { return 7; } var out = print(1) + ',' + window();",
    ],
    // §6.2.5.5 GetValue, step 3.a: an unresolvable reference throws a ReferenceError.
    [
      "none without a declaration",
      "var out; try { event; } catch (e) { out = String(e instanceof ReferenceError) + typeof opener; }",
    ],
  ])("%s", async (_shape, program) => agreesWithNode(program, true, runnerOptions()), 120_000);
});

// The runner skips TypeScript's semantic diagnostics; the default reports an undeclared name as one of several codes.
describe("an undeclared DOM name under the default diagnostics", () => {
  it.each([
    [
      "in dead code it keeps no binding",
      "var a = function () { class A extends HTMLElement {} return A; }; var b = () => ({ opener, d: document }); var out = 'ok';",
    ],
    // §13.5.3 The typeof operator, step 2.a: an unresolvable reference answers "undefined"; GetValue throws for it.
    [
      "typeof answers and a read throws",
      `var out = [typeof window, typeof self, typeof document, typeof event].join();
       try { window; } catch (e) { out += e.name; } try { document.title; } catch (e) { out += e.name; }`,
    ],
  ])(
    "%s",
    async (_shape, program) => agreesWithNode(program, true, { ...runnerOptions(), skipSemanticDiagnostics: false }),
    120_000,
  );
});
