// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #5355 — `Intl.DateTimeFormat` was a SHELL: `new Intl.DateTimeFormat(...)`
// yielded `undefined` and its first method call trapped. The host lane fixed it
// with an extern-class bridge to the host's ICU-backed object; that bridge left
// main with the JS host mode (#8057, branch js-host-mode). What stays is the
// standalone/WASI bound: there is no ICU in pure Wasm, so the constructor is a
// compile error (#6986) and no `Intl_*` host import leaks into the binary.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

describe("#5355 — Intl.DateTimeFormat without a host", () => {
  it("standalone REFUSES at compile time instead of answering undefined", async () => {
    // The declared standalone bound. On base the constructor silently produced
    // `undefined` and the first method call then trapped. There is no ICU in pure
    // Wasm, so refusing is the correct answer; #6986 moved the refusal from a
    // run-time TypeError to a compile error that names the host accelerator.
    const result = await compile(
      `export function test(): number { const f = new Intl.DateTimeFormat("en-US"); return (f as any) === undefined ? 10 : 11; }`,
      { target: "standalone", fileName: "issue-5355-refuse.ts" },
    );
    expect(result.success).toBe(false);
    expect(result.errors.map((error) => error.message).join("\n")).toContain(
      "Intl.DateTimeFormat is not available in --target standalone",
    );
  });

  it("leaks no Intl host import into standalone or wasi", async () => {
    // The #2961 no-leak ratchet: no `Intl_*` import may reach a host-free binary.
    for (const target of ["standalone", "wasi"] as const) {
      const result = await compile(
        `export function test(): string {
           return String(new Intl.DateTimeFormat("en-US").format(0));
         }`,
        { target, fileName: "issue-5355-leak.ts", skipSemanticDiagnostics: true },
      );
      expect(result.success).toBe(false);
      expect(result.imports.map((entry) => entry.name).filter((name) => name.startsWith("Intl_"))).toEqual([]);
      expect(result.errors.filter((error) => error.message.includes("Intl_"))).toEqual([]);
      expect(result.errors.map((error) => error.message).join("\n")).toContain("--host-accelerator intl");
    }
  });
});
