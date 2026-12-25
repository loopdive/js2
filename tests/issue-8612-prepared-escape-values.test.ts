// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8612) `escape` and `unescape` as values on the Prepared path. Their direct calls are
// `tests/issue-8400-prepared-escape.test.ts`.
import { afterEach, describe, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions());
/** For a program that changes a global: Node runs it in a realm of its own. */
const agreesInOwnRealm = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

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

  it(
    "a write of the global object's property is what the name reads",
    () => agrees(`var g = globalThis; g.escape = function (x) { return "mine"; }; var out = escape("a b");`),
    240_000,
  );
});
