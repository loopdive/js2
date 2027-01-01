// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { shippedFiles } from "../src/node/library/library-text.js";
import { WASI_LIBRARY } from "../src/node/library/shipped-library.js";
import { commands } from "./helpers/commands-with-threads.js";
import { runWasiModule } from "./helpers/wasi-command.js";

it("keeps a plain filesystem access independent of async_hooks", () => {
  const { files, bindings } = shippedFiles(
    WASI_LIBRARY,
    new Map([["fs", new Set(["access"])]]),
    (name) => name === "access",
  );
  expect(bindings.some((binding) => binding.name === "fs/answers")).toBe(true);
  expect(bindings.some((binding) => binding.name === "fs/requests")).toBe(false);
  expect(files.some((file) => file.id === "internal/async_hooks")).toBe(false);
});

const program = String.raw`
import { access, accessSync, stat } from "node:fs";
import { access as promiseAccess } from "node:fs/promises";
import { createHook, executionAsyncId, triggerAsyncId, executionAsyncResource, asyncWrapProviders, AsyncLocalStorage } from "node:async_hooks";
const seen = new Map(), log = [], store = new AsyncLocalStorage();
const label = id => seen.get(id)?.label || "-";
let enabled = false;
const nested = createHook({ init(id, kind) {
  if (kind.startsWith("FSREQ")) log.push("nested " + label(id));
}});
const hook = createHook({
  init(id, kind, trigger, resource) {
    if (!kind.startsWith("FSREQ")) return;
    const name = kind + (seen.size + 1);
    seen.set(id, { label: name, resource });
    log.push(["init",name,label(trigger),id === resource.getAsyncId(),
      resource.getProviderType() === asyncWrapProviders[kind],
      resource.promise instanceof Promise, Object.hasOwn(resource, "oncomplete")].join(" "));
    if (!enabled) { enabled = true; nested.enable(); }
  },
  before(id) {
    if (seen.has(id)) log.push(["before",label(id),label(triggerAsyncId()),executionAsyncId()===id,
      seen.get(id).resource === executionAsyncResource(),store.getStore()].join(" "));
  },
  after(id) { if (seen.has(id)) log.push("after " + label(id) + " " + (executionAsyncId()===id)); },
  destroy(id) { if (seen.has(id)) log.push("destroy " + label(id)); }
}).enable();
accessSync(".");
store.run("outer", () => access(".", err => {
  log.push(["success", err === null, label(executionAsyncId()),store.getStore()].join(" "));
  store.run("inner", () => stat("absent-10469", error => {
    log.push(["error",error.code,label(executionAsyncId()),store.getStore()].join(" "));
    promiseAccess("absent-10469").catch(e => {
      log.push("rejected " + e.code);
      return promiseAccess(".");
    }).then(() => setImmediate(() => {
      hook.disable();
      nested.disable();
      console.log(log.join("\n"));
    }));
  }));
}));
`;

it.each(["wasi", "linear"] as const)(
  "matches Node file resource lifetimes on %s",
  async (target) => {
    const cwd = mkdtempSync(join(tmpdir(), "js2-fs-requests-"));
    try {
      const expected = execFileSync(process.execPath, ["--input-type=module", "-e", program], {
        cwd,
        encoding: "utf8",
      });
      expect(expected).toContain("nested FSREQCALLBACK2");
      expect(expected).toContain("before FSREQPROMISE3 FSREQCALLBACK2 true true inner");
      expect(expected).toContain("destroy FSREQPROMISE4");
      const { binary } = await commands(program, {
        target,
        fileName: "program.mjs",
        ir: true,
        skipSemanticDiagnostics: true,
      });
      const result = await runWasiModule(binary, { args: ["program.mjs"], preopens: { ".": cwd } });
      expect(result.err).toBe("");
      expect(result.status).toBe(0);
      expect(result.out).toBe(expected);
    } finally {
      rmdirSync(cwd);
    }
  },
  600_000,
);
