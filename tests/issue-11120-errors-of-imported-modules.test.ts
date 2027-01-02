// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#11120) Who imports a module that fails gets its error: the modules between them are no unhandled rejections.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterAll, describe, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { runWasiModule } from "./helpers/wasi-command.js";

const root = mkdtempSync(join(tmpdir(), "js2-11120-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const FAILING = {
  "failing.mjs": `import "./cycle.mjs"; await 0; throw new RangeError("from below");`,
  "cycle.mjs": `import "./failing.mjs"; await 0;`,
  "beside.mjs": `import "./cycle.mjs"; await 0;`,
  "between.mjs": `import "./failing.mjs"; import "./beside.mjs"; console.log("never");`,
};

/** Runs `main.mjs` beside the failing modules. */
async function run(main: string) {
  const folder = mkdtempSync(join(root, "project-"));
  for (const [name, text] of Object.entries({ ...FAILING, "main.mjs": main })) writeFileSync(join(folder, name), text);
  // The compiler never waits, and a worker that never does either cannot report to vitest.
  await setImmediate();
  const how = { target: "wasi", ir: true, prefer: "quick-build" } as const;
  const { binary, errors } = await compileProject(join(folder, "main.mjs"), how);
  expect(errors.filter(({ severity }) => severity === "error")).toEqual([]);
  return runWasiModule(binary);
}

describe("#11120 the error of an imported module", () => {
  // Not against Node: version 22 never ends here, as it does not answer the second import().
  it("does not end a program that catches it", async () => {
    const { out, err, status } = await run(`
const failures = [];
for (const load of [() => import("./between.mjs"), () => import("./cycle.mjs")]) await load().catch((error) => failures.push(error));
console.log(failures[0].message, failures[0] === failures[1]);`);
    expect({ out, err, status }).toEqual({ out: "from below true\n", err: "", status: 0 });
  });

  it("is not reported to the watcher of Node's library where the program catches it", async () => {
    const main = `
__js2wasm_track_rejections((_promise, handled) => handled || console.log("unhandled"));
await import("./between.mjs").catch(({ message }) => console.log(message));`;
    expect(await run(main)).toEqual({ out: "from below\n", err: "", status: 0 });
  });

  it.each([
    ["does not catch it", `import("./between.mjs"); console.log("loads");`, "loads\n"],
    ["imports it at the top", `import "./between.mjs"; console.log("never");`, ""],
  ])("ends a program that %s", async (_how, main, out) => {
    expect(await run(main)).toEqual({ out, err: "RangeError: from below\n", status: 1 });
  });
});
