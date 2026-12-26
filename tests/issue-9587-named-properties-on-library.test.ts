// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9587 — the Unicode properties a program's texts spell are data. So a program that spells some runs on a compiled
// library that spells none, which it was refused before ("image holds another body of …:regexp-compiler:property").
import { expect, it } from "vitest";
import { decodeLibrary } from "../src/compiler/program-library.js";
import { compileOnLibrary } from "./helpers/program-on-library.js";
import { abortsAtRunTime, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { storedLibrary } from "./helpers/stored-library.js";

const SLOW = 300_000;

it(
  "a program that spells Unicode properties runs on a library that spells none",
  async () => {
    const library = await storedLibrary(`Math.matches = (source, text) => new RegExp(source, "u").test(text);`);
    const program = `(function (matches) {
      var results = [
        matches("^\\\\p{Alphabetic}$", "b"), matches("^\\\\p{Alphabetic}$", "1"), matches("^\\\\p{ID_Start}$", "\\u00e4"),
        new RegExp("^" + "\\\\p{Alpha}" + "$", "u").test("b"),
        new RegExp("^" + "\\\\p{Script=Greek}" + "$", "u").test("b"),
      ].join();
      if (results !== "true,false,true,true,false") throw new Error(results);
    })(Math.matches);`;
    const { binary, errors } = await compileOnLibrary(program, decodeLibrary(library));
    expect(errors.filter(({ severity }) => severity === "error")).toEqual([]);
    new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), {});
  },
  SLOW,
);

it.each(["Alph", "AlphaX", "lpha", "phabetic"])(
  "a name that shares letters with a listed one is not that one: %s",
  async (name) => {
    const source = `var listed = "\\\\p{Alpha}\\\\p{Alphabetic}", name = "${name}";
      try { new RegExp("\\\\p{" + name + "}", "u"); } catch (_) {}`;
    // The compiler can't tell a wrong name from a property it lacks, so it stops instead of answering.
    await abortsAtRunTime(source, runnerOptions(), "RegExp pattern outside the run-time compiler");
  },
  SLOW,
);
