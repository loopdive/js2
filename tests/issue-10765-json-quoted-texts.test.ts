// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10765: JSON.stringify of a text, copied as a whole or with escapes, writes what Node writes. */
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const TEXTS = `
  var out = "";
  function put(s) { out += JSON.stringify(s) + ";"; }
  var units = [0, 8, 9, 10, 11, 12, 13, 31, 32, 34, 47, 91, 92, 93, 127, 0x2028, 0xd7ff, 0xd800, 0xdbff, 0xdc00, 0xdfff, 0xe000, 0xffff];
  put("");
  // Each unit alone, first, last, and between others.
  units.forEach(function (u) {
    var c = String.fromCharCode(u);
    [c, c + "ab", "ab" + c, "a" + c + "b"].forEach(put);
    // Each pair of units: only a high surrogate before a low one stands for itself.
    units.forEach(function (v) { put(c + String.fromCharCode(v)); });
  });
  // A part of a longer text must not look at the units outside of it.
  var whole = "ab\\ud83d\\ude00cd\\"ef";
  for (var from = 0; from <= whole.length; from++)
    for (var to = from; to <= whole.length; to++) put(whole.slice(from, to));
  var joined = "";
  for (var i = 0; i < 40; i++) joined += i % 13 ? "part" + i : "\\n";
  [joined, joined.slice(5, 30), "plain ".repeat(300), "plain ".repeat(300) + "\\t", "\\u0001".repeat(300)].forEach(put);
  out += JSON.stringify({ "a\\"b": "c" }, null, "\\t") + JSON.stringify("x", function (k, v) { return v + "\\\\"; });
`;

it.each(["wasmgc", "linear"] as const)(
  "quotes texts as Node does on %s",
  (backend) => {
    const target = backend === "linear" ? "linear" : "standalone";
    return agreesWithNode(TEXTS, true, { ...runnerOptions(), target, backend }, freshRealmOut);
  },
  120_000,
);
