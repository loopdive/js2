// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Keep the two WASI builds distinct even when the criteria for lean HTTP change.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { providedModule } from "../src/ir-option/system-program.js";
import { joinNodeModules } from "../src/node-library/module-files.js";
import { LIBRARY_FILE, moduleFile } from "../src/shared/contracts/node-library-files.js";

const source = (name: string) => readFileSync(new URL(`../examples/workerd-node/${name}.js`, import.meta.url), "utf8");

it("builds the workerd example with either compact HTTP or Node's own HTTP and streams", () => {
  const files = { "server.js": source("server"), "command.js": source("command") };
  const compact = joinNodeModules({ files }, { provided: providedModule }).files;
  expect(compact[moduleFile("lean/http")]).toBeDefined();

  const original = joinNodeModules(
    { files: { ...files, "original.js": source("original") } },
    { provided: providedModule },
  ).files;
  expect(original[moduleFile("lean/http")]).toBeUndefined();
  for (const id of ["http", "_http_server", "internal/http", "net", "buffer", "internal/streams/readable"]) {
    expect(original[LIBRARY_FILE]).toContain(`"${id}": function`);
  }
});
