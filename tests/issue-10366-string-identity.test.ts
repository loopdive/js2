// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { finalIr } from "../scripts/annotate-ir.mts";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { buildNumberProgram, expectedNumber } from "./helpers/number-programs.js";

function program(step: string) {
  return `
    let calls = 0;
    function text(value) {
      let result = "";
      if (typeof value === "string" || typeof value === "number") {
        result += value;
        ${step}
      } else if (typeof value === "object" && Array.isArray(value)) {
        for (let i=0; i<value.length; i++) result += text(value[i]);
      } else if (value) {
        result += value;
      }
      return result;
    }
    function convert() { calls++; return "object"; }
    export function run() {
      const obj = {toString:convert};
      const values = ["word", 42, "", ["ab", -1, ["cd"]], null, "🐦", obj, "  "];
      let total = 0;
      for (let i=0;i<values.length;i++) {
        const value = text(values[i]);
        total = total*7 + value.length + (value === "word" ? 9 : 0);
      }
      return total + 100*calls;
    }`;
}

const cases = {
  identity: "",
  effect: 'if (typeof value === "string") calls++;',
  suffix: 'result += "!";',
  repeated: "result += result;",
  overwrite: 'result = "same";',
};

for (const backend of ["wasmgc", "linear"] as const) {
  describe(`#10366 string identities on ${backend}`, () => {
    it.each(Object.entries(cases))(
      "%s",
      async (name, step) => {
        const source = program(step);
        const { ir } = finalIr("identity.js", source, backend);
        const entry = ir.functions.find(
          (fn) => fn.name.startsWith("text") && ir.functions.some((other) => other.name === fn.name + "$general"),
        )!;
        expect(entry).toBeDefined();
        const tests = functionContents(entry)
          .ofKind("intrinsic")
          .map((op) => op.id);
        expect(tests).toContain("js.value.is_number");
        expect(tests.includes("js.value.is_string")).toBe(name === "identity");
        expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
      },
      90000,
    );
  });
}
