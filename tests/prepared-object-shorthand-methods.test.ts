// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { compile, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("uses ordinary object methods for coercion and preserves a dynamic method result", () =>
  agrees(`
    var o = { valueOf() { return 3; }, toString() { return {}; } };
    var out = String(+o) + ":" + typeof o.toString();
  `));

it("calls the same shorthand method with the actual receiver and keeps its metadata", () =>
  agrees(`
    "use strict";
    var o = { n: 8, m(x) { return this.n + x; } };
    var other = { n: 2, m: o.m };
    var out = String(o.m(3)) + ":" + String(other.m(3)) + ":" + String(o.m === other.m)
      + ":" + o.m.name + ":" + String(o.m.length) + ":" + String(o.m.hasOwnProperty("prototype"));
  `));

it("throws the intrinsic TypeError when a shorthand method is used as a constructor", () =>
  agrees(`
    "use strict";
    var o = { m() { return 3; } };
    var C = o.m;
    var out = "constructed";
    try { new C(); } catch (e) { out = String(e instanceof TypeError); }
  `));

it("refuses a super reference that needs an object-literal home", async () => {
  const result = await compile(
    "var o = { m() { return super.toString(); } }; o.m();",
    runnerOptions(),
    undefined,
    "refuse",
  );
  expect(requiredPreparedEmission(result)).toBeUndefined();
  expect(result.errors.map(({ message }) => message)).toContain("object literal super needs a home-object plan");
});
