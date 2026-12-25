// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9312 — a timer function of a `window` that the program never makes does not link the timer library.
import { expect, it } from "vitest";
import { GLOBAL_LIBRARIES } from "../src/compiler/global-libraries.js";
import { demandedLibraries, parsedDynamicCode } from "../src/compiler/realm-library-supply.js";
import { analyzeMultiSource } from "../src/checker/index.js";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { printedBy } from "./helpers/prepared-stdout.js";

function linksTimers(files: Readonly<Record<string, string>>, texts: readonly string[] = []): boolean {
  const ast = analyzeMultiSource({ ...files }, "main.mjs", undefined, { allowJs: true });
  return (
    demandedLibraries(
      GLOBAL_LIBRARIES,
      ast,
      false,
      parsedDynamicCode(texts.map((text) => ({ text, isComposed: false }))),
    ).sources.length > 0
  );
}

it.each([
  `if (typeof window != "undefined" && window.setTimeout) window.setTimeout(f, 1);`,
  `if (typeof self !== "undefined") self.clearTimeout(1);`,
  `const cancel = () => global.clearInterval;`,
])("is not linked: %s", (code) => {
  expect(linksTimers({ "main.mjs": code })).toBe(false);
});

it.each([
  `setTimeout(f, 1); window.setTimeout(f, 1);`,
  `const window = globalThis; window.setTimeout(f, 1);`,
  `globalThis.window = globalThis; window.setTimeout(f, 1);`,
  `Object.defineProperty(globalThis, "window", { value: globalThis }); window.setTimeout(f, 1);`,
  `((window) => window.setTimeout(f, 1))(globalThis);`,
  `for (const k of "window self".split(" ")) globalThis[k] = globalThis; window.setTimeout(f, 1);`,
  `Object.assign(globalThis, { ["win" + "dow"]: globalThis }); window.setTimeout(f, 1);`,
  `globalThis.setTimeout(f, 1);`,
  `const { setTimeout: later } = window;`,
])("is linked: %s", (code) => {
  expect(linksTimers({ "main.mjs": code })).toBe(true);
});

it("is linked where another module, or a text the program runs, makes the object", () => {
  const main = `import "./page.mjs"; window.setTimeout(f, 1);`;
  expect(linksTimers({ "main.mjs": main, "page.mjs": "globalThis.window = globalThis;" })).toBe(true);
  expect(linksTimers({ "main.mjs": main, "page.mjs": "" }, ["this.window = this"])).toBe(true);
  expect(linksTimers({ "main.mjs": main, "page.mjs": "" })).toBe(false);
});

it("leaves the reads as they are", async () => {
  const code = `console.log(typeof window);
if (typeof window != "undefined" && window.setTimeout) window.setTimeout(() => console.log("no"), 1);
try { window.setTimeout(() => console.log("no"), 1); } catch (error) { console.log(error.name); }`;
  const build = await compilePreparedBenchmark(
    { files: { "main.mjs": code }, entry: "main.mjs" },
    { target: "standalone" },
  );
  if (!build.ok) throw new Error(build.error);
  expect(printedBy(build.binary)).toBe("undefined\nReferenceError\n");
}, 120_000);
