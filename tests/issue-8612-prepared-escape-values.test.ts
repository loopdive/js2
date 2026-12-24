// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8612) `escape` and `unescape` as values on the Prepared path. Their direct calls are
// `tests/issue-8400-prepared-escape.test.ts`.
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions());

const ADD = `var out = "";
function add(v) { out = out + v + ","; }`;

describe("#8612 escape / unescape as values on the Prepared path", () => {
  it("identity, own properties, call, apply, callbacks and `new` agree with node", async () => {
    await agrees(`${ADD}
var functions = [escape, unescape], texts = ["a b\\u20ac", "%41%u20AC%zz"];
for (var i = 0; i < 2; i++) {
  var f = functions[i];
  add(typeof f); add(f.name); add(f.length); add(f.hasOwnProperty("prototype")); add(f(texts[i])); add(f());
  add(f.call(null, texts[i])); add(f.apply(undefined, [texts[i], 1])); add(f(null));
}
add(escape === unescape); add(functions[0] === escape); add(["x y", "z"].map(escape).join("|"));
function spread(a) { return escape(...a); }
add(spread(["a b", 1]));
try { new escape("a"); } catch (e) { add(e instanceof TypeError); }
try { functions[1]({ toString: function () { throw "thrown"; } }); } catch (e) { add(e); }`);
  }, 240_000);

  // A bare name reads the intrinsic, so a program that changes the global's property must not go on (#8679).
  it("a write of the global object's property by a computed name is the named abort, not a wrong answer", async () => {
    const source = 'var g = globalThis; g["esc" + "ape"] = function (x) { return "mine"; }; escape("a b");';
    const frame = await abortsAtRunTime(source, runnerOptions(), undefined, (body) => runInNewContext(body, {}));
    expect(frame).toContain("unmodelled:%GlobalObject%");
  }, 240_000);
});
