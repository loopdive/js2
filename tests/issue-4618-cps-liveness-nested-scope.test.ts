// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4618 CPS liveness includes pre-await nested scopes", () => {
  itAnswersAsNode([
    [
      "a hoisted fn-decl's capture survives the suspend (no ReferenceError)",
      `const Host: any = { take: (f: any) => ({ f }), Fragment: "frag-sym" };
async function act(cb: any): Promise<any> { return await cb(); }
const register: any[] = [];
function it(name: string, fn: any) { register.push(fn); }
it("x", async () => {
  const Fragment = Host.Fragment;
  function Parent(u: any): string { return u ? String(Fragment) : "other"; }
  await act(() => {
    (globalThis as any).__mid4618 = String(Host.take(Parent).f(true));
  });
  (globalThis as any).__out4618 = "resumed";
});
export async function t(): Promise<string> {
  const p = register[0]();
  if (p && typeof p.then === "function") await p;
  await new Promise((res) => setTimeout(res, 20));
  return String((globalThis as any).__mid4618);
}`,
      { t: [] },
    ],
  ]);
});
