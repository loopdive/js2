// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";

const APPEND = "s += alphabet.charAt(i & 3); s += alphabet.charAt((i + 1) & 3); s += 'λ';";

/** Reading each code unit distinguishes a missing, duplicated or misplaced write, even within a surrogate pair. */
const program = (append: string, initial = "", step = "i++") => `
  const alphabet = "A🦋漢";
  let s = "${initial}";
  for (let i = 0; i < n; ${step}) { ${append} }
  let hash = s.length;
  for (let j = 0; j < s.length; j++) hash = (hash * 31 + s.charCodeAt(j)) | 0;
  return hash;
`;

describe.each(["standalone", "linear"] as const)("#10358 string fills on %s", (target) => {
  it.each<[string, string, boolean]>([
    ["two indexed units and a literal", program(APPEND), true],
    ["a single indexed unit", program("s += alphabet.charAt(i & 3);"), true],
    ["a nonempty prefix", program(APPEND, "p"), false],
    ["a counter that skips a turn", program(APPEND, "", "i += 2"), false],
    ["a possibly empty substring", program("s += alphabet.charAt(i & 7);"), false],
    ["a negative index", program("s += alphabet.charAt((i & 3) - 1);"), false],
    ["a prefix read in the next append", program(`${APPEND} s += s.charAt(i & 3);`), false],
    ["an observable prefix", program(`${APPEND} if (s.length > 10) break;`), false],
  ])("%s", async (_name, body, fills) => {
    const js = new Function("n", body);
    const entry = typedEntryProgram(`export function run(n) { ${body} }`, [{ name: "run", arity: 1 }]);
    const result = await compileMulti({ ...entry.files }, entry.entry, {
      target,
      allowJs: true,
      emitWat: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    const run = instance.exports.run as (n: number) => number;
    for (const n of [0, -0, -1, NaN, 0.1, 1, 2, 3.5, 9, 137]) expect(run(n)).toBe(js(n));
    // Only the preallocation needs to round the turn count up.
    expect(result.wat.includes("f64.ceil")).toBe(fills);
  });
});
