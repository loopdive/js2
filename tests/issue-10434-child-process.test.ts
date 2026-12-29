// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createRequire } from "node:module";
import { expect, it } from "vitest";
import { loadForInspection } from "../scripts/node-lib/program.mts";
import { WASI_LIBRARY } from "../src/node-library/shipped-library.js";
import { shippedModule } from "../src/node-library/shipped-modules.js";
import { withNodeModules } from "../src/node-library/with-node-modules.js";
import { runCommand } from "../src/threads.js";
import { compileApart } from "./helpers/child-compile.js";

it("links the command's child_process without extending private file access", async () => {
  for (const name of ["child_process", "node:child_process"]) {
    expect(shippedModule(name, true)).toBe("child_process");
    expect(shippedModule(name, false)).toBeUndefined();
    expect(shippedModule(name, false, true)).toBeUndefined();
  }
  const entry = "./main.js";
  const files = { [entry]: 'import { spawnSync } from "node:child_process"; console.log(typeof spawnSync);' };
  const command = await withNodeModules({ files, entry }, { provided: () => undefined });
  const [target] = Object.values(command.resolutions?.[entry] ?? {});
  expect(command.files[target!]).toContain("spawnSync");
});

it("validates arguments like Node before refusing the host operation", () => {
  const gaps: string[] = [];
  const child = loadForInspection(WASI_LIBRARY, "child_process", gaps) as typeof import("node:child_process");
  const native: typeof child = createRequire(import.meta.url)("node:child_process");
  expect(Object.keys(child).sort()).toEqual(Object.keys(native).sort());
  for (const api of [native, child]) {
    expect(() => Reflect.apply(api.execFile, api, [42])).toThrow(
      expect.objectContaining({ code: "ERR_INVALID_ARG_TYPE" }),
    );
    expect(() => api.spawnSync("")).toThrow(expect.objectContaining({ code: "ERR_INVALID_ARG_VALUE" }));
  }
  expect(gaps).toEqual([]);
  const file = "js2-no-such-program";
  const denied = expect.objectContaining({ code: "ERR_ACCESS_DENIED", permission: "ChildProcess", resource: file });
  expect(() => child.spawnSync(file)).toThrow(denied);
  expect(() => child.execFile(file)).toThrow(denied);
  expect(gaps).toEqual([]);
});

it("limits a compiled Node command's selfSpawn grant to its parent instance", { timeout: 300000 }, async () => {
  const built = await compileApart(
    `
      import { spawnSync } from "node:child_process";
      const [executable, entry, mode] = process.argv;
      function run() {
        if (mode === "grandchild") return 99;
        if (mode === "child" && process.env.TEST !== "private") return 98;
        try {
          const result = spawnSync(process.execPath, [entry, mode === "child" ? "grandchild" : "child"], {
            env: { TEST: "private" }
          });
          return result.status === 23 && result.signal === null ? 42 : 97;
        } catch (error) {
          if (error.code !== "ERR_ACCESS_DENIED" || error.resource !== process.execPath) throw error;
          return mode === "child" && executable === process.execPath ? 23 : 21;
        }
      }
      process.exitCode = run();
    `,
    {
      fileName: "command.mjs",
      target: "wasi",
      ir: true,
      skipSemanticDiagnostics: true,
      prefer: "quick-build",
      emitWat: false,
    },
  );
  if (!built.success) throw new Error(JSON.stringify(built.errors));
  const args = ["/command.mjs"];
  expect(runCommand(built.binary, { args })).toBe(21);
  expect(runCommand(built.binary, { args, selfSpawn: "/bin/js2" })).toBe(42);
});
