// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9755: the analysis of a program does not see the libraries of the compiler, so it proves nothing about their code. */
import { describe, expect, it } from "vitest";
import { run } from "./helpers/sealed-programs.js";

const DECODE = `new TextDecoder().decode(new Uint8Array([239, 187, 191, 97])).length`;

describe("#9755 private fields of a library", { timeout: 120_000 }, () => {
  it.each(["standalone", "linear"])(
    "keep their values beside a class whose instances are structs, %s",
    async (target) => {
      const source = `class Counter { #n = 1; add() { this.#n++; return this.#n; } }
      function test() { return [${DECODE}, new Counter().add()].join(); }`;
      expect(await run(source, "real", { target })).toEqual({ answer: "1,2", sealed: ["Counter"] });
    },
  );
});
