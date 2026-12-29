// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { afterEach, expect, it } from "vitest";
import { shippedFiles } from "../src/node-library/library-text.js";
import { WASI_LIBRARY } from "../src/node-library/shipped-library.js";
import { commands } from "./helpers/commands-with-threads.js";
import { runWasiModule } from "./helpers/wasi-command.js";
import { printedWithoutAborts, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

it("includes the private entry with createHook and namespace access, and leaves it out for storage alone", () => {
  const held = (members: "all" | Set<string>) => {
    const { bindings } = shippedFiles(WASI_LIBRARY, new Map([["async_hooks", members]]), () => false);
    return bindings.some(({ text }) => text.includes("__js2wasm_promise_hooks"));
  };
  expect(held(new Set(["AsyncLocalStorage"]))).toBe(false);
  expect(held(new Set(["createHook"]))).toBe(true);
  expect(held("all")).toBe(true);
});

const events = `
const ids = new Map();
const id = p => ids.get(p) || 0;
function init(p, parent) { ids.set(p, ids.size + 1); console.log("init", id(p), id(parent)); }
function before(p) { console.log("before", id(p)); }
function after(p) { console.log("after", id(p)); }
function settled(p) { console.log("settled", id(p)); }
`;
const native = `const stop = require("node:v8").promiseHooks.createHook({ init, before, after, settled });`;
const ours = `
__js2wasm_promise_hooks(init, before, after, settled);
function stop() { __js2wasm_promise_hooks(undefined, undefined, undefined, undefined); }
`;

it.each([
  "new Promise(resolve => resolve(1)).then(x => { throw x; }).catch(() => 2).then(stop);",
  "Promise.resolve({then(resolve) { resolve(1); }}).then(x => x);",
  "Promise.resolve(1).then(x => Promise.resolve(x)).finally(() => {});",
  "(async () => { await 0; await Promise.resolve(1); return 2; })().then(() => {});",
  "let done; const p = new Promise(r => { done = r; }); p.then(() => {}); stop(); done(1);",
])(
  "matches Promise resource identity, parent and job order for %s",
  async (body) => {
    const expected = execFileSync(process.execPath, ["-e", events + native + body], { encoding: "utf8" })
      .trim()
      .split("\n");
    expect(expected[0]).toBe("init 1 0");
    expect(expected).toContain("init 2 1");
    expect(await printedWithoutAborts(events + ours + body, runnerOptions())).toEqual(expected);
  },
  300_000,
);

it("keeps the rejection watcher through replacement and removal of Promise hooks", async () => {
  const source = `
    function first() { console.log("first"); }
    function second() { console.log("second"); }
    __js2wasm_promise_hooks(first);
    __js2wasm_track_rejections((promise, handled) => console.log("watch", handled));
    Promise.resolve(1);
    __js2wasm_promise_hooks(second);
    Promise.resolve(2);
    __js2wasm_promise_hooks();
    Promise.reject(3).catch(() => {});
  `;
  expect(await printedWithoutAborts(source, runnerOptions())).toEqual(["first", "second", "watch 0", "watch 1"]);
}, 300_000);

const program = String.raw`
import { createHook, executionAsyncId, triggerAsyncId, executionAsyncResource, AsyncResource, AsyncLocalStorage } from "node:async_hooks";
setImmediate(() => {
const log = [];
const resources = new Map();
const storage = new AsyncLocalStorage();
const hook = createHook({
  init(id, kind, trigger, resource) {
    if (kind !== "PROMISE" && kind !== "manual") return;
    const label = kind + (resources.size + 1);
    resources.set(id, { label, resource });
    log.push("init " + label + " " + (resources.get(trigger)?.label || "-"));
  },
  before(id) {
    if (resources.has(id)) log.push("before " + resources.get(id).label);
  },
  after(id) {
    if (resources.has(id)) log.push("after " + resources.get(id).label);
  },
  promiseResolve(id) {
    if (resources.has(id)) log.push("done " + resources.get(id).label);
  },
  destroy(id) {
    if (resources.has(id)) log.push("destroy " + resources.get(id).label);
  }
}).enable();
function report() {
  const item = resources.get(executionAsyncId());
  log.push([item.label, item.resource === executionAsyncResource(), resources.get(triggerAsyncId())?.label, storage.getStore()].join(" "));
}
const resource = new AsyncResource("manual", { requireManualDestroy: true });
resource.runInAsyncScope(report);
resource.emitDestroy();
storage.run("outer", () => {
  Promise.resolve(1).then(report).then(() => { throw new Error("caught"); }).catch(report);
});
setImmediate(() => {
  hook.disable();
  Promise.resolve().then(() => console.log(log.join("\n")));
});
});
`;

it.each(["wasi", "linear"] as const)(
  "delivers Node async_hooks events on %s",
  async (target) => {
    const expected = execFileSync(process.execPath, ["--input-type=module", "-e", program], { encoding: "utf8" });
    expect(expected).toContain("PROMISE3 true PROMISE2 outer");
    expect(expected).toContain("destroy manual1");
    const { binary } = await commands(program, {
      target,
      fileName: "program.mjs",
      ir: true,
      skipSemanticDiagnostics: true,
    });
    const result = await runWasiModule(binary, { args: ["program.mjs"] });
    expect(result.err).toBe("");
    expect(result.status).toBe(0);
    expect(result.out).toBe(expected);
  },
  300_000,
);
