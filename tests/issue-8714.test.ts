// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8714 — a value a generator reads inside a `try` stays the value it read when the variable is written after the read.
import { afterEach, expect, it, vi } from "vitest";
import type { IrInstr, IrValueId } from "../src/ir/nodes.js";
import { WriteOrder } from "../src/ir/async/suspending-write-order.js";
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

it(
  "keeps a value that a conditional passes on, whichever arm it takes",
  async () =>
    logs(
      `function* g(a, b) {
  try {
    var x = a > "b" ? a : a; a = "q"; log.push(x, a);
    const y = (yield 1) ? a : (log.push("no"), a); a = "r"; log.push(y, a);
    var z = b ? (yield 2, b ? a : a) : a; a = "s"; log.push(z + (a = "t") + a);
    var u = (yield 3) || a; a = "u"; log.push(u, a);
    for (var i = 0; i < 2; i++) { var w = i ? a : (yield i, a); a = a + i; log.push(w, a); }
    var s; switch (i) { case 2: s = b ? a : a; a = "v"; default: log.push(s, a); }
  } finally { log.push(x, z, a); }
}`,
      'g("p", 1)',
    ),
  SLOW,
);

it("answers which values outlive a write, one write after the other", () => {
  const value = (id: number) => id as IrValueId;
  const write = (slotIndex: number, id: number): IrInstr => ({
    kind: "slot.write",
    slotIndex,
    value: value(id),
    result: null,
    resultType: null,
  });
  const read = (slotIndex: number, id: number): IrInstr => ({
    kind: "slot.read",
    slotIndex,
    result: value(id),
    resultType: null,
  });
  // 1 is used by the write itself, 2 after it, 3 only by a write of another slot, 4 at the end.
  const order = new WriteOrder(
    [read(0, 1), read(0, 2), write(0, 1), write(1, 2), read(0, 3), write(1, 3), read(1, 4), write(1, 3)],
    [value(4)],
  );
  expect([
    order.outlivesWrite(value(1), 0, 0),
    order.outlivesWrite(value(2), 1, 0),
    order.outlivesWrite(value(3), 4, 0),
    order.outlivesWrite(value(4), 6, 1),
  ]).toEqual([false, true, false, true]);
});
