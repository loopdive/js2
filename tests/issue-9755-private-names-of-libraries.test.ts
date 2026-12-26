// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9755: the analysis of a program does not see the libraries of the compiler, so it proves nothing about their code.
 * `issue-9351-web-classes.test.ts` has the classes of the web platform.
 */
import { describe, expect, it } from "vitest";
import { run } from "./helpers/sealed-programs.js";
import { runWasiCommand } from "./helpers/wasi-command.js";

describe("#9755 the classes of a library", { timeout: 120_000 }, () => {
  it.each(["standalone", "linear"])("keep their private fields beside a class that has structs, %s", async (target) => {
    const source = `class Counter { #n = 1; add() { this.#n++; return this.#n; } }
      function test() { return [new TextDecoder().decode(new Uint8Array([239, 187, 191, 97])).length, new Counter().add()].join(); }`;
    expect(await run(source, "real", { target })).toEqual({ answer: "1,2", sealed: ["Counter"] });
  });

  it("get the arrays that the program gives them", async () => {
    const { out, err, status } = await runWasiCommand(`process.stdout.write(String(new Blob(["ab", "c"]).size));`);
    expect({ out, err, status }).toEqual({ out: "3", err: "", status: 0 });
  });
});
