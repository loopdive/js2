// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterAll, expect, it } from "vitest";
import { own } from "../src/node/library/library-text.js";
import { NodeLibrary } from "../scripts/node/lib/lib-source.mts";
import { HOOKS, META } from "../scripts/node/lib/module-hooks.mts";
import { loadForInspection } from "../scripts/node/lib/program.mts";
import { CHECKOUT } from "../scripts/node/tests/fetch.mjs";
import { loadTestGraph } from "../scripts/node/tests/graph.mts";
import { ES_LIBRARY } from "./helpers/node-test-files.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2 hooks ")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
function write(name: string, text: string) {
  const file = join(root, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}
// Graph construction only needs the public surface. These functions must never run.
for (const [file, text] of Object.entries({
  ...ES_LIBRARY,
  "lib/module.js": "exports.registerHooks = () => { throw Error('host registration'); };",
  "lib/url.js": "exports.URL = class {};",
  "lib/buffer.js": "exports.Buffer = class {};",
  [`lib/${HOOKS}.js`]: "exports.registerHooks = () => { throw Error('host registration'); };",
  [`lib/${META}.js`]: "function createImportMetaResolve(base,loader,parent) { throw Error('host resolution'); }",
  "test/answer.json": "42",
  "test/asset.txt": "hello",
  "test/lazy.mjs": `import * as a from "./answer.json"; import b from "./answer.json" with {type:"json"}; export {a,b};`,
}))
  write(file, text);
const library = new NodeLibrary(root);
function graph(body: string) {
  const entry = write("test/main.mjs", body);
  return loadTestGraph(entry, root, library);
}
const registration =
  'import { registerHooks } from "node:module"; registerHooks({ resolve(){ throw Error("guest only"); } });';

it("links metadata resolution without evaluating guest callbacks or capturing a local name", () => {
  const result = graph(
    "// Flags: --experimental-import-meta-resolve\n" +
      registration +
      'const __node_meta_resolve = 5; import.meta.resolve("x");',
  );
  expect(result.unverified).toEqual([]);
  const files = result.modules!.onLibrary().files;
  expect(files["./es0.mjs"]).toContain("resolveFor as __node_meta_resolve_");
  expect(files["./start.js"]).toContain("createImportMetaResolve(url, loader, true)");
});
it("links the two types of a lazy JSON request and leaves an eager mismatch visible", () => {
  const lazy = graph(registration + 'await import("./lazy.mjs");');
  expect(lazy.unverified).toEqual([]);
  const { files } = lazy.modules!.onLibrary();
  expect(files["./data0.mjs"]).toContain("42");
  expect(files["./es1.mjs"]).toContain('from "__node_js_');
  expect(files["./es1.mjs"]).toContain('from "./answer.json" with');
  expect(files["./data0.mjs?type=json.js"]).toContain("runtime.commonJS");
  expect(graph(registration + 'import "./lazy.mjs";').unverified).toContain("unverified ES request: ./answer.json");
});
it("does not grant text imports to programs without a loader", () => {
  const request = 'await import("./asset.txt");';
  expect(graph(request).missingModules).toContain("./asset.txt");
  const text = graph(registration + request);
  expect(text.missingModules).toEqual([]);
  expect(text.modules!.onLibrary().files["./start.js"]).toContain("loader.prepare(");
});

// Exercise Node's actual hook chain whenever its pinned sources are available.
it.skipIf(!existsSync(join(CHECKOUT, "lib", HOOKS + ".js")))(
  "runs the original chain in reverse registration order and refuses unlinked redirects",
  () => {
    const pinned = new NodeLibrary(CHECKOUT);
    const hooks = loadForInspection(pinned, HOOKS) as typeof import("node:module");
    const plain = Object.assign((name: string) => name, { resolve: (name: string) => name });
    let guarded = plain;
    const runtime = {
      installHooks: (_: unknown, guard: (req: typeof plain) => typeof plain) => {
        guarded = guard(plain);
      },
      builtin: (id: string) => ({ module: { isBuiltin }, url: { URL }, buffer: { Buffer } })[id],
      missing: (name: string) => {
        throw Error("unlinked " + name);
      },
    };
    const loader = runInNewContext(own(pinned, "module-hooks"))(runtime, hooks);
    const order: string[] = [];
    const a = hooks.registerHooks({
      resolve(name, context, next) {
        order.push("a");
        return next(name, context);
      },
    });
    const b = hooks.registerHooks({
      resolve(name, context, next) {
        order.push("b");
        return next(name, context);
      },
    });
    const url = "file:///tmp/index.mjs";
    const resolve = () => loader.resolveSync(url, { specifier: "path" }).url;
    expect(resolve()).toBe("node:path");
    expect(() => guarded("path")).toThrow("unlinked");
    expect(() => guarded.resolve("path")).toThrow("unlinked");
    b.deregister();
    expect(resolve()).toBe("node:path");
    expect(order).toEqual(["b", "a", "a"]);
    a.deregister();
    expect(guarded("path")).toBe("path");
    expect(guarded.resolve("path")).toBe("path");
    const bad = hooks.registerHooks({ resolve: () => ({ url: "file:///elsewhere", shortCircuit: true }) });
    expect(() =>
      loader.prepare([
        { specifier: "./index.mjs", parentURL: url, url, type: "javascript", format: "module", expected: "module" },
      ]),
    ).toThrow("unlinked");
    bad.deregister();
    const entry = {
      specifier: "./index.mjs",
      parentURL: url,
      url,
      type: "javascript",
      format: "module",
      expected: "module",
      source: "export {};",
      last: 1,
    };
    const child = {
      ...entry,
      specifier: "./asset.txt",
      url: "file:///tmp/asset.txt",
      format: "text",
      expected: "text",
      source: "hello",
    };
    const changes = hooks.registerHooks({ load: () => ({ source: "other", format: "module", shortCircuit: true }) });
    expect(() => loader.prepare([entry, child])).toThrow("unlinked");
    changes.deregister();
    const loading: string[] = [];
    const handle = hooks.registerHooks({
      load(address, context, next) {
        loading.push(address);
        if (address === child.url) return next(address, { ...context, format: "text" });
        return next(address, context);
      },
    });
    loader.prepare([entry, child]);
    loader.prepare([entry, child]);
    expect(loading).toEqual([url, child.url]);
    handle.deregister();
  },
  60000,
);
