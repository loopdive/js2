// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10264) A module may export another one as an object whose name is a text: `export * as "all" from`. */
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { proven } from "./helpers/proven-functions.js";
import { runWasiModule } from "./helpers/wasi-command.js";

const M = `export function size(value) { return typeof value; }
  function twice(n) { return n * 2; }
  export const own = twice(4);`;
const ENTRY = `import { "all" as all } from "./middle.js"; console.log(all.size("a"), all.size(1), all.own);`;
const NAMES = { "a text": `"all"`, "an identifier": "all" };

describe("#10264 a module's object", () => {
  it.each(Object.entries(NAMES))("has what the module exports where its name is %s", async (_name, name) => {
    const files = { "m.js": M, "middle.js": `export * as ${name} from "./m.js";`, "main.js": ENTRY };
    const result = await compileMulti(files, "main.js", { ir: true, target: "wasi" });
    expect(result.errors).toEqual([]);
    expect((await runWasiModule(result.binary)).out).toBe("string number 8\n");
  });

  it.each(Object.entries(NAMES))("keeps the calls of its functions unknown where its name is %s", (_name, name) => {
    const files = { "m.js": M, "middle.js": `export * as ${name} from "./m.js";`, "main.js": ENTRY };
    // `size` can be called through the object with anything, `twice` cannot.
    expect(proven(files)).toEqual(["twice(n number) number"]);
  });
});
