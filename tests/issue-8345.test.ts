// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

it(
  "word boundaries and multiline anchors read their neighbours by side inside a lookbehind",
  () =>
    agreesWithNode(
      String.raw`
var show = function (m) { return m === null ? "null" : m.index + ":" + m[0]; };
var out = [
  show("abc def".match(/(?<=\b)[d-f]{3}/)),
  show("ab cdef".match(/(?<=\B)\w{3}/)),
  show("ab cdef".match(/(?<=\B)(?<=c(?<=\w))\w{3}/)),
  show("abcdef".match(/(?<=\b)[d-f]{3}/)),
  show("abc def".match(/(?<!\b)\w/)),
  show("abc def".match(/(?<!\B)d/)),
  show("abc def".match(/(?<=\b\w+)\s/)),
  show("abc def".match(/\b[d-f]+\b/)),
  show("ab cdef".match(/\B\w{3}/)),
  show("a\nbc".match(/(?<=^)b/m)),
  show("a\nbc".match(/(?<=a$)\nb/m)),
  show("a\nbc".match(/(?<=^)b/)),
  "x y".replace(/(?<=\b)/g, "|"),
].join(",");
`,
      true,
      runnerOptions(),
    ),
  300_000,
);
