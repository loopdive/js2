// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#11106) A file that a program takes only types from is neither compiled nor run; one that it also loads is. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { compileMulti, compileProject } from "../src/index.js";
import { stdoutOf } from "./helpers/prepared-stdout.js";

const root = mkdtempSync(join(tmpdir(), "js2-11106-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A file that prints its name when it runs, and holds a text that shows whether it is in the module. */
const noting = (name: string, rest = ""): string => `console.log("${name} runs"); ${rest}`;
const SHAPE = noting("shape", `import { unit } from "./unit.ts"; export class Shape { size = unit; }`);
const UNIT = noting("unit", "export const unit = 2;");
const FILES = { "shape.ts": SHAPE, "unit.ts": UNIT };

it.each<[string, Record<string, string>, string]>([
  ["import type", { "main.ts": `import type { Shape } from "./shape.ts"; let s: Shape | undefined;` }, ""],
  [
    "import type * as",
    { "main.ts": `import type * as shapes from "./shape.ts"; let s: shapes.Shape | undefined;` },
    "",
  ],
  ["a name only used as a type", { "main.ts": `import { Shape } from "./shape.ts"; let s: Shape | undefined;` }, ""],
  ["export type", { "main.ts": `export type { Shape } from "./shape.ts";` }, ""],
  [
    "types that refer to each other",
    {
      "main.ts": `import type { Shape } from "./shape.ts"; let s: Shape | undefined;`,
      "shape.ts": noting("shape", `import { Area } from "./area.ts"; export class Shape { area = new Area(); }`),
      "area.ts": noting("area", `import { Shape } from "./shape.ts"; export class Area { of?: Shape = undefined; }`),
    },
    "",
  ],
  [
    "a file whose import runs for another one",
    { "main.ts": `import type { Shape } from "./shape.ts"; import "./unit.ts"; let s: Shape | undefined;` },
    "unit runs\n",
  ],
  [
    "a file that another one loads",
    {
      "main.ts": `import type { Shape } from "./shape.ts"; import "./other.ts"; let s: Shape | undefined;`,
      "other.ts": `import { Shape } from "./shape.ts"; console.log(new Shape().size);`,
    },
    "unit runs\nshape runs\n2\n",
  ],
  [
    "a file that import() loads",
    {
      "main.ts": `import type { Shape } from "./shape.ts"; let s: Shape | undefined;
        console.log("main"); import("./shape.ts").then(({ Shape }) => console.log(new Shape().size));`,
    },
    "main\nmain ends\nunit runs\nshape runs\n2\n",
  ],
  [
    "a file that an import() with a computed name loads",
    {
      "main.ts": `import type { Shape } from "./shape.ts"; let s: Shape | undefined;
        const load = (name: string) => import("./" + name + ".ts"); load("shape").then(({ Shape }) => console.log(new Shape().size));`,
    },
    "main ends\nunit runs\nshape runs\n2\n",
  ],
  [
    "a const enum",
    {
      "main.ts": `import { Shape } from "./shape.ts"; console.log(Shape.Square);`,
      "shape.ts": noting("shape", "export const enum Shape { Circle = 3, Square = 7 }"),
    },
    "7\n",
  ],
  [
    "a file that a require of another name loads",
    {
      "main.ts": `import { createRequire } from "node:module"; import type * as word from "./word.cjs";
        const load = createRequire(import.meta.url); const { text } = load("./word.cjs") as typeof word; console.log(text);`,
      "word.cjs": `exports.text = "loaded";`,
    },
    "loaded\n",
  ],
])("%s", { timeout: 120_000 }, async (title, files, printed) => {
  const directory = join(root, title.replaceAll(/\W/g, "-"));
  for (const [name, text] of Object.entries({ ...FILES, ...files })) {
    mkdirSync(dirname(join(directory, name)), { recursive: true });
    writeFileSync(join(directory, name), name === "main.ts" ? `${text} console.log("main ends");` : text);
  }
  const { success, errors, binary } = await compileProject(join(directory, "main.ts"), { target: "standalone" });
  expect(success, JSON.stringify(errors)).toBe(true);
  const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
  expect(stdoutOf(instance.exports)).toBe(printed.includes("main ends") ? printed : printed + "main ends\n");
  const isCompiled = (["latin1", "utf16le"] as const).some((code) =>
    Buffer.from(binary).includes("shape runs", 0, code),
  );
  expect(printed.includes("shape runs") || !isCompiled).toBe(true);
});

it("still refuses a global that only such a file declares", async () => {
  const files = {
    "main.ts": `import type { T } from "./types.ts"; let t: T = 1; console.log(counter, t);`,
    "types.ts": "declare global { var counter: number } export type T = number;",
  };
  const { success, errors } = await compileMulti(files, "main.ts", { target: "standalone" });
  expect([success, errors[0]?.message]).toEqual([false, expect.stringContaining("'counter'")]);
});
