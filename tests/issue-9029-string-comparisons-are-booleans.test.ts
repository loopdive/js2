// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9029 — a test kept in a variable and used as a value: Node's `assert` and `inspect` do so throughout.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("agrees with node: tests of every kind as values", async () => {
  await agreesWithNode(
    `function C() {}
class K {}
function list(v) {
  const text = typeof v === "string", other = typeof v !== "string", same = String(v) === "ab", none = v === null,
    missing = v === undefined, either = v == null, c = v instanceof C, k = v instanceof K;
  return [text, other, same, none, missing, either, c, k].join();
}
function logical(v) {
  const text = typeof v === "string", none = v === null;
  return [text && v.length, none || 5, text ?? 1, none ? "n" : text].join();
}
function captured(v) {
  const text = typeof v === "string", none = v === null;
  return [1].map(() => [text && v.length, none || v, text + 1, "" + none].join()).join();
}
var values = ["ab", 1, null, undefined, new C(), new K()], out = [];
for (var i = 0; i < values.length; i++) out.push(list(values[i]), logical(values[i]));
for (var i = 0; i < 4; i++) out.push(captured(values[i]));
out = out.join("|");`,
    true,
    runnerOptions(),
  );
}, 300_000);
