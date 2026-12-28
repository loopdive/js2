// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Script } from "node:vm";
import { expect, it } from "vitest";
import { linkedomUnits } from "./dogfood/linkedom-upstream-suite.mjs";
import { setupNpmCompatCatalogPackage } from "./dogfood/npm-compat-catalog.mjs";

// Exercise the registration adapter offline against the pinned worker. These
// checks are separate from the upstream files scored by the benchmark.
async function run(name: string, body: string) {
  const { root, pin } = setupNpmCompatCatalogPackage("linkedom");
  const url = pathToFileURL(join(root, pin.entryModule)).href;
  const linkedom = await import(/* @vite-ignore */ url);
  const file = `test/interface/${name}.js`;
  const source = `const { parseHTML } = global[Symbol.for('linkedom')];\n${body}`;
  const tests: Array<() => Promise<void>> = [];
  new Script('"use strict";\n' + linkedomUnits([{ file, source }])).runInNewContext({
    linkedom,
    setTimeout,
    it: (title: string, test: () => Promise<void>) => {
      expect(title).toBe(file);
      tests.push(test);
    },
  });
  expect(tests).toHaveLength(1);
  return tests[0]();
}

function registry(last: string) {
  return run(
    "custom-element-registry",
    `
const { customElements, HTMLElement, document } = parseHTML("<html/>");
node = document.createDocumentFragment();
customElements.whenDefined("el-0").then(C => assert(C, customElements.get("el-0")));
customElements.whenDefined("el-1").then(C => assert(C, customElements.get("el-1")));
for (let i = 0; i < 31; i++) {
  class Element extends HTMLElement {}
  customElements.define("el-" + i, Element);
  assert(customElements.getName(Element), "el-" + i);
}
customElements.whenDefined("el-2").then(async C => {
  await Promise.resolve();
  ${last}
});`,
  );
}

function observer(last: string) {
  return run(
    "mutation-observer",
    `
const { document, MutationObserver } = parseHTML("<html/>");
(async () => {
  const root = document.documentElement;
  let received = [];
  const observer = new MutationObserver(records => { received = records; });
  observer.observe(root, { attributes: true });
  for (let i = 0; i < 12; i++) {
    root.setAttribute("data-" + i, "value");
    assert(received.length, 0);
  }
  await new Promise(resolve => setTimeout(resolve, 10));
  ${last}
})();`,
  );
}

it("waits for all whenDefined callbacks and rejects partial or failed assertions", async () => {
  await registry('assert(C, customElements.get("el-2"));');
  await expect(registry("")).rejects.toThrow("Expected 34 assertions, got 33");
  await expect(registry('assert(C, null, "late definition");')).rejects.toThrow("late definition");
});

it("waits for observer delivery and rejects partial or failed assertions", async () => {
  await observer("assert(received.length, 12);");
  await expect(observer("")).rejects.toThrow("Expected 13 assertions, got 12");
  await expect(observer('assert(received.length, 0, "late mutation");')).rejects.toThrow("late mutation");
});
