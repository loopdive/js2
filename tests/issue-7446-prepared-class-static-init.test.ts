// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7446 — the Prepared path's `<module-init>` lowers the script's statements, not its class definitions, so a
// top-level class's static block or static field initializer was neither run nor refused: the program compiled and
// gave a wrong answer. It was refused first; a class's static initializer runs both now (#8336, #8760).
import { describe, expect, it } from "vitest";
import { compile, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { preparedOptions, runPrepared } from "./helpers/prepared-node-agreement.js";

const refusal = async (source: string, unlowerableBodies: "abort" | "refuse") => {
  const result = await compile(source, preparedOptions() as Test262CompileOptions, undefined, unlowerableBodies);
  return { success: result.success, codes: result.errors.map((error) => error.code) };
};

describe("#7446 — Prepared path runs class static initialization", () => {
  // Each program returns under node only if the static code ran; on main each compiled and threw or returned wrongly.
  it.each([
    ["an assignment to an outer var", "var n = 2; class C { static { n = 7; } } if (n !== 7) throw 0;"],
    [
      "several blocks in order",
      "var s = ''; class C { static { s += 'a'; } static { s += 'b'; } } if (s !== 'ab') throw 0;",
    ],
    [
      "a block beside static fields",
      "var s = ''; class C { static x = (s += 'f'); static { s += 'b'; } } if (s !== 'fb') throw 0;",
    ],
    ["a block that reads this", "var t; class C { static { t = this; } } if (t !== C) throw 0;"],
    [
      "a nested class with its own block",
      "var s = ''; class A { static { s += 'a'; class B { static { s += 'b'; } } } } if (s !== 'ab') throw 0;",
    ],
    [
      "a block calling a static private method",
      "var n = 0; class C { static #m() { return 4; } static { n = C.#m(); } } if (n !== 4) throw 0;",
    ],
    [
      "a call the path refuses elsewhere",
      "var o = {}; class C { static { Object.defineProperty(o, 'x', { value: 1 }); } } if (o.x !== 1) throw 0;",
    ],
    ["a class expression", "var n = 0; var K = class { static { n = 3; } }; if (n !== 3) throw 0;"],
  ])("runs %s", { timeout: 600_000 }, async (_label, source) => {
    expect(await runPrepared(source)).toBe("returned");
  });

  it("ends the script where a static block throws", { timeout: 600_000 }, async () => {
    expect(await runPrepared("class C { static { throw 1; } }")).toBe("threw");
  });

  // (#9341) A static auto-accessor's initializer runs with the class.
  it("runs a static accessor field", { timeout: 120_000 }, async () => {
    const source = "var n = 0; class C { static accessor x = (n = 3); } if (n !== 3) throw 0;";
    expect(await runPrepared(source)).toBe("returned");
  });

  // (#8336) An auto-accessor that stays one is refused by the class's own rule, not by the module-init's.
  it("refuses a static accessor field that holds a function", async () => {
    const source = "var n = 0; class C { static accessor x = () => (n = 3); }";
    expect(await refusal(source, "refuse")).toEqual({ success: false, codes: ["class-value-unsupported"] });
  });

  // (#8825) An exported class is a value, an anonymous default-exported one too.
  it.each([
    ["an exported class", "export var n = 0; export class C { static { n = 7; } } if (n !== 7) throw 0;"],
    [
      "an anonymous default-exported class",
      "export var n = 0; export default class { static { n = 7; } } if (n !== 7) throw 0;",
    ],
  ])("runs the static block of %s", { timeout: 120_000 }, async (_label, source) => {
    expect(await runPrepared(source)).toBe("returned");
  });

  // A class whose definition only installs members runs no code, so the program still compiles and runs.
  it.each([
    ["an empty class", "var n = 1; class C {} if (n !== 1) throw 0;"],
    ["a static field without initializer", "var n = 1; class C { static x; } if (n !== 1) throw 0;"],
    // (#8336) A static field's initializer runs where the class is evaluated.
    ["a static field initializer", "var n = 0; class C { static x = (n = 5); } if (n !== 5 || C.x !== 5) throw 0;"],
  ])("still runs %s", { timeout: 120_000 }, async (_label, source) => {
    expect(await runPrepared(source)).toBe("returned");
  });
});
