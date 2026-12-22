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
    // §6.2.5.5 GetValue, step 3.a: an unresolvable reference throws a ReferenceError.
    [
      "none without a declaration",
      "var out; try { event; } catch (e) { out = String(e instanceof ReferenceError) + typeof opener; }",
    ],
  ])("%s", async (_shape, program) => agreesWithNode(program, true, runnerOptions()), 120_000);
});
