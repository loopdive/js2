// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11083: a script of `node:vm` that js2 cannot run stops its call, not the whole program. */
import { expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { compileFilesApart } from "./helpers/child-compile.js";
import { printedBy } from "./helpers/prepared-stdout.js";

const FILES = {
  "known.js": `import { runInNewContext } from "node:vm"; export const three = () => runInNewContext("1 + 2");`,
  "main.js": `import vm from "node:vm";
    import { three } from "./known.js";
    const told = (run) => { try { return String(run()); } catch (error) { return error.message; } };
    console.log(told(() => vm.runInNewContext("gc")) + "|" + told(three) + "|" + told(() => typeof vm.runInThisContext));`,
};

it("runs the rest of the program, and the known scripts of other files", { timeout: 120_000 }, async () => {
  const result = await compileFilesApart(FILES, "main.js", { target: "standalone", ir: true, allowJs: true });
  const gap = "js2 does not provide a vm script whose text is not known when the program is compiled";
  expect(printedBy(result.binary)).toBe(`${gap}|3|function\n`);
});

it("stays an error without `ir`, as other things that js2 lacks", async () => {
  const { success, errors } = await compileMulti(FILES, "main.js", { allowJs: true });
  expect(success).toBe(false);
  expect(errors.map(({ message }) => message)).toEqual([
    expect.stringContaining("js2 does not support an unsupported vm Script or sandbox binding yet"),
  ]);
});
