// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9670) Two forms eslint uses: a generator without a written type yields dynamic values wherever it goes, and a
// module that only `import()` loads has tagged templates.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

async function run(union: string, use: string): Promise<number> {
  const source = `${union}\n/** @returns {number} */ export function run() { return ${use}; }`;
  const result = await compile(source, { fileName: "main.js", allowJs: true, ir: true, target: "standalone" });
  expect(result.errors.map(({ message }) => message)).toEqual([]);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return (instance.exports.run as () => number)();
}

describe("#9670 a generator that a built-in reads", () => {
  it.each([
    [
      "delegates to a parameter's elements",
      "function union(...sets) { return new Set((function* () { for (const s of sets) yield* s; })()); }",
      'union(new Set("abc"), new Set("cd")).size',
      4,
    ],
    [
      "yields pairs",
      "function doubles(xs) { return new Map((function* () { for (const x of xs) yield [x, x * 2]; })()); }",
      "doubles([5, 6]).get(6)",
      12,
    ],
    [
      "reads what the inner iterator returns",
      "function all(x) { return new Set((function* () { const last = yield* x; yield last; })()); }",
      "all((function* () { yield 1; yield 2; return 7; })()).size",
      3,
    ],
  ])("%s", async (_, declaration, use, expected) => {
    expect(await run(declaration, use)).toBe(expected);
  });
});

describe("#9670 a tagged template in a module that import() loads", () => {
  it("has one frozen template object per site", async () => {
    await modulesPrintAsNode({
      "late.mjs": `
        const LT = "[ab]";
        export const pattern = String.raw\`^\\s\${LT}$\`;
        const tag = (texts) => texts;
        export const site = () => tag\`x\`;
      `,
      "entry.mjs": `
        import("./late.mjs").then(({ pattern, site }) =>
          console.log(pattern, site() === site(), Object.isFrozen(site()), site().raw[0]),
        );
      `,
    });
  });
});
