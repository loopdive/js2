// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8494) White space is what JavaScript says it is, for each of the 65,536 characters.
import { expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { type Exports, instantiate } from "./helpers/neutral-programs.js";

/** Every character in turn. It stands in an object because this path takes no global string. */
const CHARACTERS = Array.from({ length: 0x10000 }, (_, code) => `\\u${code.toString(16).padStart(4, "0")}`).join("");
const SOURCE = `const characters = { all: "${CHARACTERS}" };
  function at(code) { return characters.all.substring(code, code + 1); }
  function trimmed(code) { return (at(code) + at(code) + "a" + at(code) + "b" + at(code) + at(code)).trim().length; }
  function toNumber(code) { const value = Number(at(code) + "7"); return value === value ? value : -1; }
  function parsed(code) { const value = parseInt(at(code) + "7", 10); return value === value ? value : -1; }
  function parsedFloat(code) { const value = parseFloat(at(code) + "7.5"); return value === value ? value : -1; }`;
/** Each gives a number that depends on whether the character `code` is white space. */
const NAMES = ["trimmed", "toNumber", "parsed", "parsedFloat"];

it.each(["standalone", "linear"] as const)("every character, compiled for %s", async (target) => {
  const expected = new Function(`${SOURCE} return { ${NAMES.join(", ")} };`)() as Exports;
  const program = typedEntryProgram(
    `${SOURCE}\nexport { ${NAMES.join(", ")} };`,
    NAMES.map((name) => ({ name, arity: 1 })),
  );
  const built = await compilePreparedBenchmark(program, { target });
  if (!built.ok) throw new Error(built.error);
  const actual = instantiate(built.binary);
  const wrong: unknown[] = [];
  for (const name of NAMES)
    for (let code = 0; code <= 0xffff; code++) {
      const [result, wanted] = [actual[name]!(code), expected[name]!(code)];
      if (result !== wanted) wrong.push({ name, code, result, wanted });
    }
  expect(wrong).toEqual([]);
});
