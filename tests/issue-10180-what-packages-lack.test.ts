// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10180) A package that mentions something js2 lacks, as `XMLHttpRequest` in a branch for browsers, does not stop the program
// that imports it: a warning names it, and that code throws when it is reached. The program's own code still stops.

import { describe, expect, it } from "vitest";
import { compileMulti, type CompileResult } from "../src/index.js";
import { runWasiModule } from "./helpers/wasi-command.js";

const ENTRY = "./main.ts";

/** A command: a page has every global of a browser. */
const compiled = (files: Record<string, string>): Promise<CompileResult> =>
  compileMulti(files, ENTRY, { target: "wasi" });

const lacks = ({ errors }: CompileResult): string[] =>
  errors
    .filter(({ message }) => message.startsWith("js2 does not support"))
    .map((row) => `${row.severity} ${row.file}: ${row.message}`);

const PACKAGE = `export const kind = (place) => (place === "page" ? window.name : place + "!");`;

describe("#10180 what a package lacks", { timeout: 120_000 }, () => {
  it.each([
    ["kit", "./node_modules/kit/index.js"],
    ["@a/kit", "../node_modules/@a/kit/index.js"],
    ["kit", "./node_modules/.pnpm/a@1/node_modules/kit/a.js"],
  ])("is a warning that names the package %s of %s", async (name, file) => {
    const result = await compiled({
      [ENTRY]: `import { kind } from "${file}";
        console.log(kind("wasm"));
        try { console.log(kind("page")); } catch (error) { console.log(error instanceof Error); }`,
      [file]: PACKAGE,
    });
    expect(lacks(result)).toEqual([
      `warning ${file}: js2 does not support 'window' yet. The package '${name}' uses it: that code throws an error if it is reached.`,
    ]);
    expect((await runWasiModule(result.binary)).out).toBe("wasm!\ntrue\n");
  });

  it("stays an error where the program asks for it too", async () => {
    const file = "./node_modules/kit/index.js";
    const result = await compiled({
      [ENTRY]: `import { kind } from "${file}"; console.log(kind("wasm"), window.name);`,
      [file]: PACKAGE,
    });
    expect(result.success).toBe(false);
    expect(lacks(result)).toEqual([expect.stringMatching(/^error \.\/main\.ts: js2 does not support 'window' yet/)]);
  });

  it("names a `require` that cannot be followed without js2's own word for it", async () => {
    const file = "./node_modules/kit/index.js";
    const result = await compiled({
      [ENTRY]: `import { one } from "${file}"; console.log(one);`,
      [file]: `export const one = 1; export const load = () => import("js2-unsupported:require of a computed name");`,
    });
    expect(lacks(result)[0]).toContain("does not support require of a computed name yet");
    expect((await runWasiModule(result.binary)).out).toBe("1\n");
  });
});
