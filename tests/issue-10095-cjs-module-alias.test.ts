// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import { evaluatedCommonJs, loadedCommonJs, requiredSpecifiers } from "../src/node/commonjs/cjs-module-loader.ts";
import { wrapperNames } from "../src/node/commonjs/cjs-wrapper-names.ts";
import { ModuleResolver } from "../src/resolve.ts";
import { resolveCjsLoaderGraph } from "../src/node/commonjs/cjs-loader-graph.ts";
import { unsupportedCall } from "../src/shared/contracts/unsupported-call.ts";
import { ts } from "../src/ts-api.ts";

const abort = unsupportedCall("require of a computed name");

function loader({
  before = "",
  extra = "",
  lazy = false,
  specifier = "util",
  guard = false,
  freshModule = false,
} = {}) {
  const check = guard ? "!module.nodeType && " : "";
  const text = `(function () {
    ${before}
    var freeExports = typeof exports == 'object' && exports && !exports.nodeType && exports;
    var m = freeExports && typeof module == 'object' && module && ${check}module;
    var same = m && m.exports === freeExports;
    ${extra}
    var types = m && m.require && m.require('${specifier}').types;
    if (m) m.exports = same && types;
  }());`;
  const source = ts.createSourceFile("example.cjs", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const names = requiredSpecifiers(wrapperNames(source));
  const linked = new Set([...names].filter((name) => name === "util"));
  const links = { linked, freshModule };
  return lazy ? loadedCommonJs(source, links, undefined) : evaluatedCommonJs(source, links);
}

const url = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;

/** Give Node the linked dependency as an ES module exposing the CommonJS loader. */
async function run(text: string) {
  const util = url("export function __cjs_load() { return { types: 'linked types' }; }");
  const mod = await import(/* @vite-ignore */ url(text.replace('from "util"', `from "${util}"`)));
  return mod.__cjs_load();
}

describe.each([false, true])("guarded module alias (lazy = %s)", (lazy) => {
  it("keeps the method lookup and loads the linked literal without a computed-name abort", async () => {
    const text = loader({ lazy });
    expect(text).toContain("m.require('util')");
    await expect(run(text)).resolves.toBe("linked types");
    expect(text).not.toContain(abort);
  });

  it("throws the ordinary missing module error for an unlinked literal", async () => {
    const text = loader({ lazy, specifier: "absent" });
    await expect(run(text)).rejects.toMatchObject({ code: "MODULE_NOT_FOUND", message: "Cannot find module 'absent'" });
    expect(text).not.toContain(abort);
  });
});

it.each([
  "send(m);",
  "send(m.require);",
  "m.require(name);",
  "var saved = m && m.require;",
  "var saved = enabled && m;",
  "m[key]('util');",
  "m = replacement;",
  "m.require = replacement;",
  "eval('send(m)');",
  "(eval)('send(m)');",
  "function load(m) { return m.require(name); } load(module);",
  "function leak() { return m.require; }",
  "send(require);",
])("retains the computed-name abort beside %s", (extra) => {
  expect(loader({ extra })).toContain(abort);
});

it("only accepts the inherited field guard with a fresh module", async () => {
  expect(loader({ guard: true })).toContain(abort);
  const text = loader({ guard: true, freshModule: true });
  await expect(run(text)).resolves.toBe("linked types");
  expect(text).not.toContain(abort);
});

it("retains the abort for a later read of an unknown module property", () => {
  expect(loader({ extra: "if (!module.extra) check();", freshModule: true })).toContain(abort);
});

it("retains the abort when a guard can expose the module as the receiver of an inherited getter", () => {
  const before = `Object.defineProperty(Object.prototype, "nodeType", {
    get() { if (this.require) this.require(name); }
  });`;
  expect(loader({ before, guard: true, freshModule: true })).toContain(abort);
});

it("rejects implicit calls of a hoisted function that installs a getter before the alias", () => {
  const before = `var n = "" + { valueOf: install };`;
  const extra = `function install() {
    Object.defineProperty(Object.prototype, "nodeType", {
      get() { if (this.require) this.require(dynamicName); }
    });
    return 1;
  }`;
  expect(loader({ before, extra, guard: true, freshModule: true })).toContain(abort);
});

it("allows chained stores at fixed keys of a fresh local table before the guard", async () => {
  const before = `var unused;
    var table = {}, left = "left", right = "right";
    table[left] = table[right] = true;`;
  const text = loader({ before, guard: true, freshModule: true });
  await expect(run(text)).resolves.toBe("linked types");
  expect(text).not.toContain(abort);
});

it.each([false, true])("links the guarded wrapper from ESM (earlier getter installer = %s)", async (earlier) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-10095-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const main = join(root, "main.mjs");
  const wrapper = join(root, "wrapper.cjs");
  const setup = join(root, "setup.mjs");
  writeFileSync(
    main,
    `${earlier ? 'import "./setup.mjs";' : ""}
    import value from "./wrapper.cjs";
    export default value;`,
  );
  writeFileSync(
    setup,
    `Object.defineProperty(Object.prototype, "probe", {
    get() { return this.require(globalThis.specifier); }
  });`,
  );
  writeFileSync(
    wrapper,
    `(function () {
    var m = typeof module == 'object' && module && !module.probe && module;
    if (m) m.exports = m.require('util').types;
  }());`,
  );

  const resolver = new ModuleResolver(root, { allowJs: true, target: "standalone" });
  const graph = resolveCjsLoaderGraph(main, root, resolver);
  expect(resolver.getDiagnostics()).toEqual([]);
  expect(graph.fileKeys.has(setup)).toBe(earlier);
  const text = graph.files[graph.fileKeys.get(wrapper)!];
  expect(text).toContain("m.require('util')");
  if (earlier) expect(text).toContain(abort);
  else {
    expect(text).not.toContain(abort);
    await expect(run(text)).resolves.toBe("linked types");
  }
});
