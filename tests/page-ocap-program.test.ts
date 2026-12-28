// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, expect, it } from "vitest";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";
import { build } from "./helpers/web-page.js";

// Let Vitest deliver the previous result before the next synchronous compilation.
afterEach(() => new Promise<void>((resolve) => setImmediate(resolve)));

function start(result: Awaited<ReturnType<typeof build>>, domRoot: Element, pageGlobals = {}) {
  const imports = buildCompiledImports(result, {}, { domRoot, pageGlobals });
  const instance = new WebAssembly.Instance(
    new WebAssembly.Module(result.binary as BufferSource),
    imports as unknown as WebAssembly.Imports,
  );
  imports.setInstance!(instance);
  (instance.exports.__module_init as (() => void) | undefined)?.();
  return wrapCompiledExports(result, instance);
}

const source = `
const button = document.createElement("button");
button.textContent = "inside";
document.body.appendChild(button);
let seen = "";
button.addEventListener("click", event => { seen += event.type; });
export function read() {
  const grant = indexedDB.open("test");
  return [grant, typeof window.localStorage, typeof window.innerWidth, window.self === window,
    document.body.parentNode === null, document.querySelector("aside") === null, button.textContent, seen].join();
}
export function update() {
  try { button.textContent = "changed"; return "ok"; } catch { return "denied"; }
}
`;

it.each(["standalone", "linear"] as const)(
  "applies page capabilities to compiled %s programs",
  async (target) => {
    const result = await build(source, target, { allowJs: true, fileName: "main.js" });
    const { window } = new JSDOM("<section></section><aside>outside</aside>");
    try {
      const root = window.document.querySelector("section")!;
      const api = start(result, root, { indexedDB: { open: (key: string) => "ok-" + key } }) as {
        read(): string;
        update(): string;
      };
      const button = root.querySelector("button")!;
      button.click();
      expect(api.read()).toBe("ok-test,undefined,undefined,true,true,true,inside,click");
      expect(api.update()).toBe("ok");
      window.document.querySelector("aside")!.append(button);
      button.click();
      expect(api.update()).toBe("denied");
      expect(button.textContent).toBe("changed");
      root.append(button);
      expect(api.read()).toBe("ok-test,undefined,undefined,true,true,true,changed,click");
    } finally {
      window.close();
    }
  },
  120_000,
);

it("draws the bundled notebook without a native canvas handle or HTML strings", async () => {
  const source = readFileSync(new URL("../website/demos/notebook/notebooks/spiral/chart.ts", import.meta.url), "utf8");
  const result = await build(source, "standalone", { deferTopLevelInit: true });
  const { window } = new JSDOM("<main></main>");
  try {
    let draws = 0;
    Object.defineProperty(window.HTMLCanvasElement.prototype, "getContext", {
      value: () => ({
        drawImage() {
          draws++;
        },
        beginPath() {},
        arc() {},
        fill() {},
      }),
    });
    const root = window.document.querySelector("main")!;
    const api = start(result, root) as {
      learning_rate(): number;
      plot_points(x: number[], y: number[], arm: number[]): void;
    };
    expect(root.querySelector("canvas")!.width).toBe(360);
    expect(api.learning_rate()).toBeCloseTo(0.01);
    api.plot_points([0], [0], [0]);
    expect(draws).toBe(1);
    const slider = root.querySelector("input")!;
    slider.value = "-1";
    slider.dispatchEvent(new window.Event("input"));
    expect(root.querySelector("span")!.textContent).toBe("0.1000");
  } finally {
    window.close();
  }
}, 120_000);
