// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { pageUse } from "../src/ir-option/page-program.js";
import { sendsOnlyLiterals } from "../src/ir-option/page-scalars.js";
import { buildCompiledImports, instantiateWasm, moduleExceptionToHost } from "../src/runtime.js";
import { CALL_BACK } from "../src/shared/contracts/page-abi.js";
import { build, run } from "./helpers/web-page.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";

function isScalar(source: string) {
  const ast = analyzeMultiSource({ "main.js": source }, "main.js", undefined, {
    allowJs: true,
    skipSemanticDiagnostics: true,
  });
  const { joined } = pageUse(ast, true);
  expect(joined).toBeDefined();
  return sendsOnlyLiterals(ast.entryFile, joined!);
}

it("allows only literal arguments along a document chain", () => {
  expect(isScalar('document.body.setAttribute("a", "b"); document.body.focus();')).toBe(true);
});

it.each([
  "document.body.appendChild(document.createElement('p'))",
  "document.body.onclick = () => {}",
  "document.body.animate({opacity: 1})",
  "document.body?.click()",
  "document['body'].click()",
  "const el = document.body; el.click()",
  "document.body.requestFullscreen().then()",
  "export {}; document.body.click()",
])("keeps the general protocol for %s", (source) => {
  expect(isScalar(source)).toBe(false);
});

for (const target of ["standalone", "linear"] as const) {
  it(`${target} omits the callback export but keeps request order and mount checks`, async () => {
    await yieldToRpc();
    const result = await build(
      `
      document.getElementById("panel").textContent = "Hallo";
      document.querySelector("main p");
      document.body.textContent = "unreachable";
    `,
      target,
      { deferTopLevelInit: true, libraryLink: "static" },
    );
    const { window } = new JSDOM("<main><p>outside</p><section><p id=panel></p></section></main>");
    try {
      const root = window.document.querySelector("section")!;
      const seen: string[] = [];
      const host = buildCompiledImports(result, undefined, {
        domRoot: root,
        onRequest: (request) => seen.push(request[0] + ":" + request[2]),
      });
      const { instance } = await instantiateWasm(result.binary, host.env);
      host.setInstance!(instance);
      expect(instance.exports[CALL_BACK]).toBeUndefined();
      expect(() => {
        try {
          (instance.exports.__module_init as () => void)();
        } catch (error) {
          throw moduleExceptionToHost(error, instance.exports as Record<string, Function>);
        }
      }).toThrow(/Outside the granted DOM operations/);
      expect(seen).toEqual(["global:document", "call:getElementById", "set:textContent", "call:querySelector"]);
      expect(root.textContent).toBe("Hallo");
      expect(window.document.querySelector("p")!.textContent).toBe("outside");
    } finally {
      window.close();
    }
  }, 120_000);

  it(`${target} keeps the callback export for an event handler`, async () => {
    await yieldToRpc();
    const page = run(
      await build('document.body.addEventListener("click", e => { document.body.textContent = e.type; });', target, {
        deferTopLevelInit: true,
      }),
    );
    try {
      expect(typeof page.instance.exports[CALL_BACK]).toBe("function");
      page.root.click();
      expect(page.root.textContent).toBe("click");
    } finally {
      page.window.close();
    }
  }, 120_000);
}
