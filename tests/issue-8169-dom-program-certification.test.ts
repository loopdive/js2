// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8169 (#8053 PR B) — program-level DOM certification: handle families from
// the lib-declared interface and module-slot certification by provenance.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";

describe("#8169 program-level DOM certification", () => {
  it("dispatches an IR-retained and a directly compiled callback owner through one dispatcher", async () => {
    const calendar = readFileSync(new URL("../website/playground/examples/dom/calendar.ts", import.meta.url), "utf8");
    // `extra` shares no call-graph component with Calendar, so the IR keeps
    // Calendar's owners while `"n" + selStart` leaves `extra` to the direct front end.
    const source = `${calendar}
export function extra(): void {
  const tag: string = "extra";
  const b = document.createElement(tag);
  b.addEventListener("click", () => {
    selStart++;
    b.textContent = "n" + selStart;
  });
  document.body.appendChild(b);
}`;
    const { root } = await render(source, (exports) => {
      (exports.main as () => void)();
      (exports.extra as () => void)();
    });
    const button = root.children.find(({ tag }) => tag === "extra")!;
    button.click();
    expect(button.textContent, "rendered").toBe("n0");
    const before = root.render();
    const calendarTarget = findElement(root, (element) => element.tag !== "extra" && element.hasListener("click"))!;
    calendarTarget.click();
    expect(root.render(), `Calendar click dispatches`).not.toBe(before);
  });

  it("renders an HTMLDivElement module slot through the ordinary standalone pipeline", async () => {
    const source = `
      let slot: HTMLDivElement | null = null;
      export function main(): void {
        const host = document.body;
        host.innerHTML = "";
        slot = document.createElement("div");
        slot.style.cssText = "x";
        if (slot !== null) { slot.textContent = "hi"; host.appendChild(slot); }
      }
    `;
    const { root } = await render(source, (exports) => (exports.main as () => void)());
    expect(root.render(), "rendered").toBe(`<body><div style="x">hi</div></body>`);
  });
});

/** Compile for the standalone target, instantiate against a fake DOM root, and run `start`. */
async function render(
  source: string,
  start: (exports: WebAssembly.Exports) => void,
): Promise<{ readonly root: FakeRoot; readonly result: CompileResult }> {
  const result = await compile(source, { fileName: "program.ts", target: "standalone" });
  expect(result.errors).toEqual([]);
  const root = new FakeRoot("body");
  const imports = buildCompiledImports(result, { dateNow: () => CLOCK_EPOCH_MS }, { domRoot: root });
  const { instance } = await WebAssembly.instantiate(result.binary!, result.importObject);
  imports.setInstance?.(instance);
  start(wrapCompiledExports(result, instance));
  return { root, result };
}

const CLOCK_EPOCH_MS = 1_700_000_000_000;

class FakeElement {
  readonly children: FakeElement[] = [];
  readonly style = { cssText: "", background: "" };
  textContent = "";
  private html = "";
  private readonly listeners = new Map<string, () => void>();
  constructor(readonly tag: string) {}
  get innerHTML(): string {
    return this.html;
  }
  set innerHTML(value: string) {
    this.html = value;
    if (value === "") this.children.length = 0;
  }
  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, listener);
  }
  click(): void {
    this.listeners.get("click")?.();
  }
  hasListener(type: string): boolean {
    return this.listeners.has(type);
  }
  appendChild(child: FakeElement): FakeElement {
    this.children.push(child);
    return child;
  }
  contains(candidate: unknown): boolean {
    return candidate === this || this.children.some((child) => child.contains(candidate));
  }
  render(): string {
    const background = this.style.background ? `;bg=${this.style.background}` : "";
    const style = this.style.cssText || background ? ` style="${this.style.cssText}${background}"` : "";
    return `<${this.tag}${style}>${this.textContent}${this.children.map((child) => child.render()).join("")}</${this.tag}>`;
  }
}

function findElement(root: FakeElement, test: (element: FakeElement) => boolean): FakeElement | undefined {
  if (test(root)) return root;
  for (const child of root.children) {
    const found = findElement(child, test);
    if (found) return found;
  }
  return undefined;
}

class FakeRoot extends FakeElement {
  get body(): FakeElement {
    return this;
  }
  createElement(tag: string): FakeElement {
    return new FakeElement(tag);
  }
}
