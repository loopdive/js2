// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #7898 — the Prepared path's class-value rules (#7840, `src/ir/classes/prepared-class-refusals.ts`) count only value reads of a
 * class binding. A name in a type position (an annotation, a type alias or interface body, a type-level `typeof`) is
 * erased and reads nothing, so it no longer refuses the whole program at select.
 */
import { describe, expect, it } from "vitest";
import { prepareIrProgramSources } from "../src/ir/prepared-program/program-source.js";
import { sourceInput } from "./helpers/typed-program-fixtures.js";

const FN = "export function f(a: number): number { return a + 1; }\n";
const CLASS = "class C { x!: number; }\n";
const TARGETS = ["host", "standalone"] as const;

const prepare = (source: string, target: (typeof TARGETS)[number]) =>
  prepareIrProgramSources({ ...sourceInput({ "./entry.ts": source }), policy: { backend: "wasmgc", target } });

describe("#7898 a class named only in a type position reads no class value", () => {
  describe.each(TARGETS)("on the %s policy", (target) => {
    it.each([
      ["a type alias", `${FN}${CLASS}type P = C;\n`],
      ["a type-level typeof", `${FN}${CLASS}type Q = typeof C;\n`],
      ["an interface member's type", `${FN}${CLASS}interface I { c: C; }\n`],
    ])("prepares a program that names the class only in %s", (_name, source) => {
      expect(prepare(source, target)).toMatchObject({ kind: "prepared" });
    });

    it("lets a parameter typed with the class reach its own type refusal at build", () => {
      expect(prepare(`export function g(c: C): number { return 1; }\n${CLASS}`, target)).toMatchObject({
        kind: "unsupported",
        code: "type-resolution-unsupported",
        stage: "build",
      });
    });

    it.each([
      ["an `as` cast", `${CLASS}export function g(v: any): number { const c = v as C; return 1; }\n`],
      ["a `satisfies` check", `${CLASS}export function g(): number { const o = {} satisfies Partial<C>; return 1; }\n`],
      ["a type argument", `${CLASS}export function g(): number { const a: Array<C> = []; return a.length; }\n`],
      ["a type predicate", `${CLASS}export function g(v: any): v is C { return false; }\n`],
    ])("does not refuse %s naming the class as a class read", (_name, source) => {
      expect(prepare(source, target)).not.toMatchObject({ code: "class-value-unsupported" });
    });

    it.each([
      ["new C()", `${CLASS}export function g(): number { const c = new C(); return 1; }\n`],
      ["a run-time typeof C", `${CLASS}export function g(): string { return typeof C; }\n`],
    ])("still counts %s as a read of the class value", (_name, source) => {
      expect(prepare(source, target)).toMatchObject({ kind: "unsupported", code: "class-value-unsupported" });
    });
  });
});
