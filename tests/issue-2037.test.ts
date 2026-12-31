// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#2037 standalone NamedEvaluation of destructuring-default fns/classes", () => {
  itAnswersAsNode([
    [
      "for-head: cover-parenthesized default gets the binding name",
      `export function test() {
        let r = 0;
        for (var { cover = (function () {}) } = {}; r < 1; ) {
          const nm = cover.name;
          r = nm === "cover" ? 1 : (typeof nm === "string" ? 100 + nm.length : 999);
        }
        return r;
      }`,
      { test: [] },
    ],
    [
      "for-head: cover-comma initializer stays anonymous",
      `export function test() {
        let r = 0;
        for (var { xCover = (0, function () {}) } = {}; r < 1; ) {
          const nm = xCover.name;
          // pass when the name is empty (anonymous); fail (999) if it picked up "xCover"
          r = nm === "xCover" ? 999 : (typeof nm === "string" ? 1 + nm.length : 998);
        }
        return r;
      }`,
      { test: [] },
    ],
    [
      "var multi-binding: fn / arrow / generator each named",
      `export function test() {
        var { fn = function () {}, arrow = () => {}, gen = function* () {} } = {};
        return (fn.name === "fn" ? 1 : 0) * 100 +
               (arrow.name === "arrow" ? 1 : 0) * 10 +
               (gen.name === "gen" ? 1 : 0);
      }`,
      { test: [] },
    ],
    [
      "let multi-binding: fn / arrow named",
      `export function test() {
        let { fn = function () {}, arrow = () => {} } = {};
        return (fn.name === "fn" ? 1 : 0) * 10 + (arrow.name === "arrow" ? 1 : 0);
      }`,
      { test: [] },
    ],
    [
      "let single-binding: class default gets the binding name",
      `export function test() {
        let { C = class {} } = {};
        const nm = C.name;
        return nm === "C" ? 1 : (typeof nm === "string" ? 100 + nm.length : 999);
      }`,
      { test: [] },
    ],
  ]);
});
