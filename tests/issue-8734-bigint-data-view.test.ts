// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8734 — DataView's four BigInt accessors on the Prepared path. The answers are node's, in a fresh realm.
import { afterEach, describe, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

/** `source` answers as node in a fresh realm, compiled as the runner compiles a script: with untyped arguments. */
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

const VIEW = "var out = '', buffer = new ArrayBuffer(12), view = new DataView(buffer);\n";
const VALUES = [
  ...["0n", "1n", "-1n", "9223372036854775807n", "-9223372036854775808n", "9223372036854775808n"],
  ...["18446744073709551615n", "18446744073709551616n", "-18446744073709551617n", "0x123456789abcdef0fedcba98n"],
  ...["-0x123456789abcdef0fedcba98n", "4294967296n", "-4294967297n"],
];

describe("#8734 — DataView with BigInt elements", () => {
  it("writes the low 64 bits and reads them signed and unsigned, in both byte orders", async () => {
    await agrees(
      `${VIEW}var values = [${VALUES.join(", ")}];
for (var i = 0; i < values.length; i++) for (var order = 0; order < 2; order++) {
  view.setBigInt64(1, values[i], order === 1);
  out += view.getBigInt64(1, order === 1) + " " + view.getBigUint64(1, order === 1) + " " + view.getUint8(1) + " ";
  view.setBigUint64(3, values[i]);
  out += view.getBigUint64(3) + " " + view.getBigInt64(3, true) + " " + view.getUint32(3) + "\\n";
}`,
    );
  });

  it("answers BigInts a program can compute with and compare", async () => {
    await agrees(
      `${VIEW}view.setBigUint64(0, 0xffffffffffffffffn);
var all = view.getBigUint64(0);
out += typeof all + (all + 1n) + (all === 18446744073709551615n) + (view.getBigInt64(0) === -1n) + (all > 1) + (all * all);
view.setBigUint64(4, all - 5n, true);
out += view.getBigUint64(4, true) + BigInt.asIntN(64, all);`,
    );
  });

  it("converts the offset, the value and the byte order in that order, then checks the bounds", async () => {
    const step = (letter: string, body: string) => `{ valueOf: function () { log += "${letter}"; ${body} } }`;
    await agrees(
      `${VIEW}var log = "";
function answer(f) {
  try { var v = f(); out += typeof v + String(v); } catch (e) { out += e.name; }
  out += "[" + log + "]"; log = "";
}
var two = ${step("o", "return 2;")}, far = ${step("o", "return 5;")}, negative = ${step("o", "return -1;")};
var ten = ${step("v", "return 10n;")}, number = ${step("v", "return 10;")};
answer(function () { return view.setBigInt64(two, ten); });
answer(function () { return view.getBigInt64(two); });
answer(function () { return view.setBigInt64(far, ten); });
answer(function () { return view.setBigInt64(negative, ten); });
answer(function () { return view.setBigUint64(far, number); });
answer(function () { return view.setBigInt64(0, 1); });
answer(function () { return view.setBigInt64(0); });
answer(function () { return view.setBigInt64(0, "12"); });
answer(function () { return view.setBigInt64(0, "x"); });
answer(function () { return view.setBigInt64(0, true, {}); });
answer(function () { return view.setInt32(0, "7"); });
answer(function () { return view.getBigInt64(); });
answer(function () { return view.getBigInt64(4) + view.getBigUint64(4); });
answer(function () { return view.getBigUint64(5); });
answer(function () { return view.getBigInt64.call(buffer, 0); });`,
    );
  });

  it("are functions: called through a value, untyped, replaced", async () => {
    await agrees(
      `${VIEW}var get = view.getBigInt64, set = DataView.prototype.setBigUint64;
function read(any, at) { return any.getBigInt64(at) + 1n; }
set.call(view, 0, 41n);
out += get.call(view, 0) + read(view, 0) + get.name + get.length + set.name + set.length;
view.getBigInt64 = function () { return "own"; };
out += view.getBigInt64(0);`,
    );
  });
});
