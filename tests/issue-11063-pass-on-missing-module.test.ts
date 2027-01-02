// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #11063 — A file that only passes on what a missing module exports leaves the rest of the program as it is.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { printed } from "./helpers/commands-with-threads.js";

const root = mkdtempSync(join(tmpdir(), "js2-11063-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const PASSED_ON = `
  import * as all from "missing-module";
  import main, { named } from "missing-module";`;
const FILES = {
  "builtins.ts": `${PASSED_ON}
    export { all, main, named };
    export const own = 1;`,
  "main.ts": `
    import { all, main, named, own } from "./builtins.ts";
    const attempt = (read: () => unknown) => {
      try { return read(); } catch (error) { return error instanceof Error; }
    };
    console.log(own, attempt(() => all), attempt(() => main), attempt(() => (named as any)()));`,
  "entry.ts": `${PASSED_ON} export { named };`,
};
for (const [name, text] of Object.entries(FILES)) writeFileSync(join(root, name), text);

const compiled = (entry: string) =>
  compileProject(join(root, entry), { target: "wasi", ir: true, prefer: "quick-build" });

it("throws where the program uses such a name", { timeout: 120_000 }, async () => {
  expect(printed((await compiled("main.ts")).binary)).toBe("1 true true true\n");
});

it("names what an entry does not export", { timeout: 120_000 }, async () => {
  const { success, errors } = await compiled("entry.ts");
  expect(success).toBe(true);
  expect(errors.map(({ message }) => message)).toEqual([expect.stringMatching(/^js2 does not export 'named'/)]);
});
