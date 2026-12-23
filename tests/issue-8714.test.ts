// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8714 — a value a generator reads inside a `try` stays the value it read when the variable is written after the read.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;
/** The program that iterates `call` of `generator` answers its log as node does. */
const logs = (generator: string, call: string) =>
  agreesWithNode(
    `var log = [];\n${generator}\nfor (var v of ${call}) log.push(v);\nvar out = log.join();`,
    true,
    runnerOptions(),
  );

it(
  "keeps a read value in a variable, an operand and the finally",
  async () =>
    logs(
      `function* g() {
  var a = null;
  try { a = "x"; yield 1; var t = a; a = "n"; log.push(t, a); a = "y"; log.push(a + (a = "z") + a); }
  catch (e) {} finally { log.push(t + a); }
}`,
      "g()",
    ),
  SLOW,
);

it(
  "answers the old value of a postfix increment and swaps two variables",
  async () =>
    logs(
      `function* g(a, b) {
  try {
    while (a < 3) { log.push(a++ + ":" + a); yield a; }
    var t = a; a = b; b = t; yield a;
    if (b > 0) { t = a; a = b; }
    log.push(t, a, b);
  } finally { log.push("end" + a); }
}`,
      "g(0, 7)",
    ),
  SLOW,
);

it(
  "keeps a value through nested regions",
  async () =>
    logs(
      `function* g() {
  var a = 1;
  try {
    var o = a;
    try { yield a; var t = a; a = a + 5; log.push(t, o); if (a > 3) throw a; }
    catch (e) { var u = a; a = 9; log.push(u, e, a); yield u; }
    finally { var w = a; a = a * 2; log.push(w, a); }
    log.push(o, a++, a);
  } finally { log.push("end", o, a); }
}`,
      "g()",
    ),
  SLOW,
);
