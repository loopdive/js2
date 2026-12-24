// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9085 — a String method taken off a string by an object pattern, on the Prepared standalone path.
import { expect, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { analyzeMultiSource } from "../src/checker/index.js";
import { stringTypedOf } from "../src/ir/dynamic/source-dynamic-contracts.js";
import { foldsBuiltinMember, pristineBuiltinGlobal } from "../src/ir/realm/builtin-global-binding.js";
import { programObjects } from "../src/ir/objects/source-plain-objects.js";

const SLOW = 180_000;
const HTML = `var special = /[&<]/g, names = { "&": "&amp;", "<": "&lt;" };
var name = function (m) { return names[m]; };
`;

it.each([
  ["html-escaper's declaration", `const { replace } = "";`, "replace"],
  ["another name", `const { replace: put } = String.prototype;`, "put"],
  ["a computed string key", `const { ["replace"]: put } = "";`, "put"],
  ["a string key", `const { "replace": put } = "";`, "put"],
  ["an assignment", `var put; ({ replace: put } = "");`, "put"],
])(
  "%s: the method calls its replacement function",
  async (_, taken, put) =>
    agreesWithNode(`${HTML}${taken}\nvar out = ${put}.call("a<b&", special, name);`, true, runnerOptions()),
  SLOW,
);

it(
  "methods without a RegExp, two at once and inside a function, agree with node",
  async () =>
    agreesWithNode(
      `const { trim, slice } = "";
function cut(s) { const { slice: part } = String(s); return part.call(s, 1); }
var out = trim.call(" a ") + slice.call("abc", 1) + cut("xyz");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it("a pattern on a value that is not typed as a string holds no RegExp", () => {
  const holds = (source: string) => {
    const { checker, sourceFiles } = analyzeMultiSource({ "./entry.ts": source }, "./entry.ts");
    const globals = {
      isPristineGlobal: pristineBuiltinGlobal(checker, sourceFiles),
      foldsBuiltinMember: foldsBuiltinMember(checker, sourceFiles),
    };
    const lane = { stringTyped: stringTypedOf(checker) };
    return programObjects(sourceFiles, false, globals, undefined, undefined, undefined, lane).realmFamilies.has(
      "regexp",
    );
  };
  expect(holds(`const { match } = "a";`)).toBe(true);
  expect(holds(`const { match } = Date.now() ? "a" : { match: 1 };`)).toBe(true);
  expect(holds(`const { match } = "a" as any;`)).toBe(false);
  expect(holds(`function find({ match, search }) { return match || search; }`)).toBe(false);
  expect(holds(`const { match } = { match: 1 };`)).toBe(false);
});
