// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11083: a script of `node:vm` that js2 cannot run stops its call, not the whole program. */
import { expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { compileFilesApart } from "./helpers/child-compile.js";
import { printedBy } from "./helpers/prepared-stdout.js";

const FILES = {
  "known.js": `import vm from "node:vm"; export const three = () => vm.runInNewContext("1 + 2");
    export const arrayOf = (context) => vm.runInContext("Array", context); vm.createContext();`,
  "main.js": `import vm from "node:vm";
    import { arrayOf, three } from "./known.js";
    const told = (run) => { try { return String(run()); } catch (error) { return error.message; } };
    const works = [
      () => vm.runInNewContext("gc"),
      three,
      () => typeof vm.runInThisContext,
      () => arrayOf(vm.createContext({}, { name: "x" })),
      () => arrayOf({}),
      () => new vm.Script("1"),
    ];
    console.log(works.map(told).join("|"));`,
};

it("runs the rest of the program, and the known scripts of other files", { timeout: 300_000 }, async () => {
  const result = await compileFilesApart(FILES, "main.js", { target: "standalone", ir: true, allowJs: true });
  const gap = "js2 does not provide a vm script whose text is not known when the program is compiled";
  const noContext = 'The "contextifiedObject" argument must be an vm.Context.';
  expect(printedBy(result.binary)).toBe(`${gap}|3|function|${gap}|${noContext}|${gap}\n`);
});

it("stays an error without `ir`, as other things that js2 lacks", async () => {
  const { success, errors } = await compileMulti(FILES, "main.js", { allowJs: true });
  expect(success).toBe(false);
  expect(errors.map(({ message }) => message)).toEqual([
    expect.stringContaining("js2 does not support an unsupported vm Script or sandbox binding yet"),
  ]);
});
