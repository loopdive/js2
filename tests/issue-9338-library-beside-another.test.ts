// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9338) A program on a compiled library that also needs the timers or the console library is compiled with the texts.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decodeLibrary } from "../src/compiler/program-library.js";
import type { RealmLibrarySupply } from "../src/compiler/realm-library-supply.js";
import { runProgram } from "../src/run/run-program.js";
import { storedLibrary } from "./helpers/stored-library.js";

const TEXT = `
Object.defineProperty(globalThis, "Answer", { value: { of: (x) => x * 2 }, writable: true, configurable: true });
export {};
`;

describe("#9338 a program on a compiled library", { timeout: 180_000 }, () => {
  const directory = mkdtempSync(join(tmpdir(), "js2-beside-"));
  let supply: Extract<RealmLibrarySupply, { kind: "compiled" }>;
  let loads = 0;
  beforeAll(async () => {
    const stored = decodeLibrary(await storedLibrary(TEXT, "mjs"));
    const load = () => {
      loads++;
      return stored;
    };
    const library = { name: "answer", globals: ["Answer"], members: [] };
    const other = { name: "other", globals: ["Other"], members: [] };
    supply = {
      library: { ...library, globals: ["Answer", "Other"] },
      kind: "compiled",
      load,
      sources: [
        { library, kind: "source", text: TEXT },
        // (#9704) Fails in every program that gets it: none names it.
        { library: other, kind: "source", text: "throw new Error('other');\nexport {};\n" },
      ],
    };
  }, 300_000);
  afterAll(() => rmSync(directory, { recursive: true }));

  async function run(program: string, library: RealmLibrarySupply = supply) {
    await new Promise((resolve) => setImmediate(resolve));
    const file = join(directory, "main.js");
    writeFileSync(file, program);
    let out = "";
    let err = "";
    const output = {
      out: (text: string) => (out += text),
      err: (text: string) => (err += text),
    };
    const code = await runProgram({ file, module: false, libraries: [library] }, output);
    return { out, err, code };
  }

  it("runs on it", async () => {
    loads = 0;
    expect(await run('console.log("" + Answer.of(21));')).toEqual({
      out: "42\n",
      err: "",
      code: 0,
    });
    expect(loads).toBe(1);
  });

  it("prints objects", async () => {
    expect(await run("console.log({ a: Answer.of(21) });")).toEqual({
      out: "{ a: 42 }\n",
      err: "",
      code: 0,
    });
  });

  it("uses timers", async () => {
    expect(await run("clearTimeout(setTimeout(() => {}, 1)); console.log('' + Answer.of(1));")).toEqual({
      out: "2\n",
      err: "",
      code: 0,
    });
  });

  it("is refused with timers where the library has no sources", async () => {
    await expect(run("setTimeout(() => Answer.of(1), 1);", { ...supply, sources: undefined })).rejects.toThrow(
      "a program on the compiled realm library answer can have no other library",
    );
  });
});
