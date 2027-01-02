// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #11099 — a quick build shares the slots of locals, too, so a recursion goes about as deep as in any other build.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";

const SOURCE = `
  let levels = 0;
  function level(text: string): number {
    levels++;
    ${Array.from({ length: 40 }, (_, at) => `if (text.length === ${at}) text = text + { text }.text.slice(1) + "${at}";`).join("\n    ")}
    return level(text) + 1;
  }
  export function depth(): number {
    try { level("a"); } catch (error) { return levels; }
    return -1;
  }`;

async function depth(prefer?: "quick-build"): Promise<number> {
  const { success, errors, binary } = await compile(SOURCE, { target: "standalone", prefer });
  expect(success, JSON.stringify(errors)).toBe(true);
  const { instance } = await WebAssembly.instantiate(binary, {});
  return (instance.exports.depth as () => number)();
}

it("reaches more than half of the depth of a default build", async () => {
  const [quick, usual] = [await depth("quick-build"), await depth()];
  expect(quick).toBeGreaterThan(0.5 * usual);
}, 120_000);
