// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11045: a project holds the files that its import() calls name, and runs each at the first such call. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

const root = mkdtempSync(join(tmpdir(), "js2-import-calls-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const FILES: Record<string, string> = {
  "log.js": `export const log = [];`,
  "typescript.ts": `import { log } from "./log.js"; log.push("typescript"); export const x: number = 5;`,
  "module.js": `import { log } from "./log.js"; import "./of-module.js"; log.push("module"); export const y = 6;`,
  "of-module.js": `import { log } from "./log.js"; log.push("of module");`,
  "common.cjs": `exports.z = 7; exports.load = () => import("./late.mjs");`,
  "late.mjs": `import { log } from "./log.js"; log.push("late"); export default 8;`,
  "broken.js": `export const = 1;`,
  "types.d.ts": `export declare const t: number;`,
  "main.ts": `import { log } from "./log.js";
    const run = async () => {
      log.push("start");
      const { y } = await import("./module.js");
      log.push("after " + y);
      const { x } = await import("./typescript.js");
      const again = await import("./module.js");
      const common = await import("./common.cjs");
      log.push([x, again.y, common.z, common.default.z, (await common.load()).default].join());
      const failed = (error) => log.push(error.constructor.name);
      await import("./none.js").catch(failed);
      await import("./broken.js").catch(failed);
      await import("./types.js").catch(failed);
    };
    run().catch((error) => log.push(String(error)));
    export const result = () => log.join(";");`,
};
for (const [name, text] of Object.entries(FILES)) writeFileSync(join(root, name), text);

it("loads the project's own files on demand", { timeout: 120_000 }, async () => {
  const options = { allowJs: true, ir: true, target: "standalone", skipSemanticDiagnostics: true } as const;
  const compiled = await compileProject(join(root, "main.ts"), options);
  expect(compiled.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  const { instance } = await WebAssembly.instantiate(compiled.binary as BufferSource, {});
  const { result } = wrapCompiledExports(compiled, instance) as { result: () => string };
  expect(result()).toBe("start;of module;module;after 6;typescript;late;5,6,7,7,8;TypeError;TypeError;TypeError");
});
