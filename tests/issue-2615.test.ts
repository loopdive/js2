// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#2615 read through a host Proxy no longer traps", () => {
  itAnswersAsNode([
    [
      "get trap returns the trap result (acceptance #1 of #1355)",
      `export function test(): number {
  const target = { attr: 1 };
  const p = new Proxy(target, { get: function () { return 2; } });
  // every read goes through the trap → 2, not the target's 1
  return p.attr + p.foo + p["attr"] + p["foo"];
}`,
      { test: [] },
    ],
    [
      "read through a proxy with no get trap does not trap at runtime",
      `export function test(): number {
  const target = { attr: 1 };
  const p = new Proxy(target, {});
  const v = p.attr;
  return typeof v === "number" ? 0 : 1;
}`,
      { test: [] },
    ],
    [
      "`in` on a proxy keeps working (regression guard)",
      `export function test(): number {
  const target = { attr: 1 };
  const p = new Proxy(target, {});
  return ("attr" in p) ? 1 : 0;
}`,
      { test: [] },
    ],
    [
      "set through a proxy routes via __extern_set",
      `export function test(): number {
  const target: any = { attr: 1 };
  const p = new Proxy(target, {});
  p.attr = 5;
  return p.attr;
}`,
      { test: [] },
    ],
    [
      "delete through a proxy routes via the boundary helper",
      `export function test(): number {
  const target: any = { attr: 1 };
  const p = new Proxy(target, {});
  delete p.attr;
  return ("attr" in p) ? 1 : 0;
}`,
      { test: [] },
    ],
    [
      "a set trap intercepts writes",
      `export function test(): number {
  let captured = 0;
  const target: any = { attr: 1 };
  const p = new Proxy(target, {
    set: function (t: any, k: any, v: any) { captured = v as number; return true; },
  });
  p.attr = 7;
  return captured;
}`,
      { test: [] },
    ],
    [
      "a Proxy (struct target) that escapes into a call keeps its struct slot, not externref",
      "export function test(): number { const t = { x: 1 }; const p = new Proxy(t, {}); Object.prototype.toString.call(p); return 1; }",
      { test: [] },
    ],
    [
      "a Proxy (struct target) that is only member-accessed IS slotted externref (keystone)",
      "export function test(): number { const t = { attr: 1 }; const p = new Proxy(t, { get: function () { return 2; } }); return p.attr; }",
      { test: [] },
    ],
  ]);
});
