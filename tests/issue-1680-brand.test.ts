// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#1680 private getter/method brand check", () => {
  itAnswersAsNode([
    [
      "private getter read on same-brand receiver returns the value",
      `class C {
  get #m(): string { return "test262"; }
  access(o: any): string { return o.#m; }
}
export function test(): f64 {
  const c = new C();
  return c.access(c) === "test262" ? 1 : 0;
}`,
      { test: [] },
    ],
    [
      "private getter read on a non-brand receiver throws TypeError",
      `class C {
  get #m(): string { return "test262"; }
  access(o: any): string { return o.#m; }
}
export function test(): f64 {
  const c = new C();
  try {
    c.access({});
    return 0;
  } catch (e) {
    return e instanceof TypeError ? 1 : 2;
  }
}`,
      { test: [] },
    ],
    [
      "private field read brand check (regression of #1365) still throws",
      `class C {
  #v: f64 = 7;
  field(o: any): f64 { return o.#v; }
}
export function test(): f64 {
  const c = new C();
  let ok = 0;
  if (c.field(c) === 7) ok += 1;
  try { c.field({}); } catch (e) { if (e instanceof TypeError) ok += 10; }
  return ok;
}`,
      { test: [] },
    ],
  ]);
});
