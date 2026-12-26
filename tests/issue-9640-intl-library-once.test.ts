// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9640 — a run compiles Intl's library once: a program that needs no other library is put on it.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { completeIntlLibrary, INTL_LIBRARY, INTL_OTHER_LOCALES, intlLibrary } from "../src/compiler/intl-library.js";
import { type CompiledLibrary, decodeLibrary } from "../src/compiler/program-library.js";
import { setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { storedLibrary } from "./helpers/stored-library.js";

const library = { name: INTL_LIBRARY, globals: ["Intl"], members: [] };

describe("the complete library", () => {
  it("has every language, and not the part that needs Temporal", () => {
    const text = completeIntlLibrary();
    expect(INTL_OTHER_LOCALES.filter((tag) => !text.includes(tag))).toEqual([]);
    expect(text).not.toContain("Temporal.PlainDate.prototype");
  });

  it("leaves a program its own text, for one that needs another library too", () => {
    const ast = analyzeMultiSource({ "test.js": 'new Intl.NumberFormat("de");' }, "test.js", undefined, {
      allowJs: true,
    });
    const supply = intlLibrary(ast, [], { library, kind: "compiled", load: vi.fn() });
    expect(supply.kind).toBe("compiled");
    expect(supply.text).toBe(intlLibrary(ast, []).text);
    expect(supply.text!.length).toBeLessThan(completeIntlLibrary().length);
  });
});

describe("a program on a compiled library of that name", { timeout: 120_000 }, () => {
  let stored: CompiledLibrary;
  beforeAll(async () => {
    setPreparedValidation(false);
    const text = `Object.defineProperty(globalThis, "Intl", { value: { stands: "in" }, configurable: true, writable: true });
String.prototype.localeCompare = function () { return 42; }; export {};`;
    stored = decodeLibrary(await storedLibrary(text, "mjs", INTL_LIBRARY));
  }, 300_000);

  it.each([
    ["names Intl", 'if (Intl.stands !== "in") throw 1;', 1],
    ["calls a method with a language", 'if ("a".localeCompare("b", "de") !== 42) throw 1;', 1],
    ["names neither", 'if ("a".length !== 1) throw 1;', 0],
  ])("%s", async (_name, source, loads) => {
    const load = vi.fn(() => stored);
    const result = await compile(source, { ...runnerOptions(), realmLibraries: [{ library, kind: "compiled", load }] });
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    expect(load).toHaveBeenCalledTimes(loads);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource), {});
    (exports.__module_init as () => void)();
  });
});
