// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10904: numbers and strings are written straight into the buffer of JSON.stringify, each size in a way of its own. */
import { describe, it } from "vitest";
import { JSON_PUT, writesAsNode } from "./helpers/json-writer-agreement.js";

// Around the powers of ten, the largest int32 and the largest integers with a double of their own.
const NUMBERS = `${JSON_PUT}
  var list = [0, -0, NaN, Infinity, 1e21, 1.2e21, 1e-7, 5e-324, 1.7976931348623157e308, 123456789012345680000];
  function around(base) {
    for (var v of [base - 1, base, base + 1, base + 0.5, base * 3, base * 7.25]) list.push(v, -v);
  }
  for (var digits = 0; digits < 21; digits++) around(Math.pow(10, digits));
  for (var bits = 29; bits < 56; bits++) around(Math.pow(2, bits));
  for (var i = 0, x = 1; i < 1500; i++) {
    x = (x * 48271) % 2147483647;
    list.push(x % Math.pow(10, 1 + (i % 9)), x * 4194301, x * 1000, -x / 8, x / 1e6, x * 1e9, x / 3);
  }
  for (var v of list) { put(function () { return v; }); out += v + ";"; }
  put(function () { return list; });
`;

const TEXTS = `${JSON_PUT}
  var escapes = ['"', "\\\\", "\\n", "\\u0001", "\\ud800", "\\udc00", "\\ud83d\\ude00", "漢", " ", "!", "[", "]"];
  var plain = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  var large = plain + plain + plain;
  for (var length = 0; length < 40; length++) {
    var flat = plain.slice(0, length), cut = large.slice(3, 3 + length), rope = "";
    for (var i = 0; i < length; i++) rope += plain[i];
    put(function () { return [flat, cut, rope, { [flat]: cut }, rope + flat]; });
    for (var at = 0; at <= length; at += length > 20 ? 5 : 1) for (var escape of escapes) {
      var text = flat.slice(0, at) + escape + flat.slice(at);
      put(function () { return [text, (large + text).slice(large.length)]; });
    }
  }
  // Runs of every length between two escapes, short ones before long ones and the other way round.
  var mixed = "";
  for (var i = 0; i < 60; i++) mixed += large.slice(0, (i * 37) % 53) + escapes[i % escapes.length];
  put(function () { return [mixed, mixed.slice(5), mixed + mixed, { m: mixed }]; });
  for (var escape of escapes) for (var i = 15; i < 60; i += 11)
    put(function () { return [escape.repeat(i), escape.repeat(i) + large + escape, large + escape.repeat(i) + plain]; });
  // The text's buffer grows within a string, between two escapes and at its end.
  for (var i = 1; i < 300; i += 7) put(function () { return ["\\n".repeat(i) + large + "\\n".repeat(i), i]; });
`;

describe.each(["wasmgc", "linear"] as const)("#10904 JSON.stringify of numbers and strings (%s)", (backend) => {
  it("writes numbers as node does", () => writesAsNode(NUMBERS, backend, "json-plain:integer"), 240_000);
  it("writes strings as node does", () => writesAsNode(TEXTS, backend, "json-plain:long-string"), 240_000);
});
