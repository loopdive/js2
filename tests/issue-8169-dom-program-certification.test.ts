// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8169 (#8053 PR B) — program-level DOM certification: handle families from
// the lib-declared interface and module-slot certification by provenance.

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { analyzeMultiSource, analyzeSource } from "../src/checker/index.js";
import { compile, type CompileResult } from "../src/index.js";
import { certifyIrStandaloneDomProgram } from "../src/ir/dom/dom-certification.js";
import { buildCompiledImports } from "../src/runtime.js";
import { ts } from "../src/ts-api.js";

// Every dom@1 operation, so the plan's all-or-nothing import census holds.
const DOM_BODY = `
  const host = document.body;
  host.innerHTML = "";
  const local = document.createElement(tag);
  local.style.cssText = "margin:0";
  local.textContent = "local";
  host.appendChild(local);
`;

const HELPERS = `
export function make(tag: string): HTMLElement {
  const e = document.createElement(tag);
  e.style.cssText = "padding:1px";
  return e;
}
`;

const MAIN = `
import { make } from "./helpers";
let slot: HTMLElement | null = null;
export function main(tag: string): void {
  ${DOM_BODY}
  slot = make(tag);
  if (slot !== null) host.appendChild(slot);
}
`;

function program(files: Record<string, string>) {
  const analyzed = analyzeMultiSource(files, "./main.ts", undefined, { skipSemanticDiagnostics: true });
  const source = (name: string) => {
    const found = analyzed.sourceFiles.find(({ fileName }) => fileName.endsWith(name));
    if (!found) throw new Error(`missing ${name}`);
    return found;
  };
  return { checker: analyzed.checker, main: source("main.ts"), helpers: source("helpers.ts") };
}

function slotOf(sourceFile: ts.SourceFile): ts.VariableDeclaration {
  for (const statement of sourceFile.statements) {
    if (ts.isVariableStatement(statement)) return statement.declarationList.declarations[0]!;
  }
  throw new Error("missing slot");
}

function findNode<T extends ts.Node>(root: ts.Node, test: (node: ts.Node) => node is T): T {
  let found: T | undefined;
  const visit = (node: ts.Node): void => {
    if (!found && test(node)) found = node;
    if (!found) ts.forEachChild(node, visit);
  };
  visit(root);
  if (!found) throw new Error("missing node");
  return found;
}

describe("#8169 program-level DOM certification", () => {
  it("certifies a slot written from a factory in another file only when the plan covers both files", () => {
    const { checker, main, helpers } = program({ "./main.ts": MAIN, "./helpers.ts": HELPERS });
    // The dom@1 plan over `main` alone stands; only its slot keeps ordinary storage.
    expect(certifyIrStandaloneDomProgram(checker, [main])?.moduleBinding(slotOf(main))).toBeUndefined();

    const plan = certifyIrStandaloneDomProgram(checker, [main, helpers]);
    expect(plan?.requiresInteraction).toBe(false);
    const slot = slotOf(main);
    const write = findNode(
      main,
      (node): node is ts.CallExpression => ts.isCallExpression(node) && node.getText() === "make(tag)",
    );
    expect(plan?.moduleBinding(slot)).toEqual({
      kind: "capability-extern",
      capability: "dom",
      className: "HTMLElement",
    });
    expect(plan?.moduleBinding(slot, write)?.className).toBe("HTMLElement");
    const helperCall = findNode(
      helpers,
      (node): node is ts.CallExpression =>
        ts.isCallExpression(node) && node.getText() === "document.createElement(tag)",
    );
    expect(plan?.operation(helperCall)?.importName).toBe("Document_createElement");
  });

  it("admits an HTMLDivElement result as the one element handle", () => {
    const source = `export function main(tag: string): void {${DOM_BODY}
      const div = document.createElement("div");
      div.textContent = "div";
      host.appendChild(div);
    }`;
    const { checker, sourceFile } = analyzeSource(source, "div.ts");
    const plan = certifyIrStandaloneDomProgram(checker, [sourceFile]);
    const call = findNode(
      sourceFile,
      (node): node is ts.CallExpression =>
        ts.isCallExpression(node) && node.getText() === `document.createElement("div")`,
    );
    expect(checker.typeToString(checker.getTypeAtLocation(call))).toBe("HTMLDivElement");
    expect(plan?.operation(call)).toMatchObject({ kind: "member-call", resultFamily: "HTMLElement" });
  });

  it("refuses typed storage to a slot written with a non-DOM value", () => {
    const forged = MAIN.replace("slot = make(tag);", "slot = make(tag);\n  slot = JSON.parse(tag);");
    const { checker, main, helpers } = program({ "./main.ts": forged, "./helpers.ts": HELPERS });
    const forgedPlan = certifyIrStandaloneDomProgram(checker, [main, helpers]);
    expect(forgedPlan?.requiresInteraction).toBe(false);
    expect(forgedPlan?.moduleBinding(slotOf(main))).toBeUndefined();

    const exact = program({ "./main.ts": MAIN, "./helpers.ts": HELPERS });
    const plan = certifyIrStandaloneDomProgram(exact.checker, [exact.main, exact.helpers]);
    const foreign = findNode(
      exact.main,
      (node): node is ts.StringLiteral => ts.isStringLiteral(node) && node.text === "",
    );
    expect(plan?.moduleBinding(slotOf(exact.main), foreign)).toBeUndefined();
  });

  it("refuses a user-declared Document class", () => {
    const source = `
      declare class Document { body: HTMLElement; createElement(tag: string): HTMLElement; }
      declare const document: Document;
      export function main(tag: string): void {${DOM_BODY}}
    `;
    const shadowed = analyzeSource(source, "user-document.ts");
    expect(certifyIrStandaloneDomProgram(shadowed.checker, [shadowed.sourceFile])).toBeUndefined();

    const { checker, main, helpers } = program({
      "./main.ts": MAIN,
      "./helpers.ts": `${HELPERS}\nexport declare class Document { body: HTMLElement; }`,
    });
    const plan = certifyIrStandaloneDomProgram(checker, [main, helpers]);
    const body = findNode(
      main,
      (node): node is ts.PropertyAccessExpression =>
        ts.isPropertyAccessExpression(node) && node.getText() === "document.body",
    );
    expect(plan?.operation(body)).toMatchObject({ kind: "member-get", receiverFamily: "Document" });
  });

  // Unprovable slots of a dom@1 plan keep ordinary storage (the provider's
  // subtree check guards their reads); they rendered on the base and must not
  // lose the plan.
  it.each([
    ["an aliased slot", `slot = document.createElement(tag); const a = slot; if (a !== null) a.textContent = "x";`, ""],
    [
      "a parameter write",
      `slot = document.createElement(tag);`,
      `export function set(e: HTMLElement): void { slot = e; }`,
    ],
    [
      "a returned slot",
      `slot = document.createElement(tag);`,
      `export function get(): HTMLElement | null { return slot; }`,
    ],
    ["a loose null comparison", `slot = document.createElement(tag); if (slot != null) host.appendChild(slot);`, ""],
    [
      "a leaking factory",
      `slot = el(tag); if (slot !== null) host.appendChild(slot);`,
      `let keep: any = 0;\nfunction el(t: string): HTMLElement { const e = document.createElement(t); keep = e; return e; }`,
    ],
  ])("keeps a dom@1 plan and its rendering for %s", async (_label, body, prelude) => {
    // A string parameter does not cross the standalone export boundary; the tag is a local.
    const source = `let slot: HTMLElement | null = null;\n${prelude}
      export function main(): void {\n  const tag: string = "p";${DOM_BODY}\n${body}\n}`;
    const { checker, sourceFile } = analyzeSource(source, "slot.ts");
    const plan = certifyIrStandaloneDomProgram(checker, [sourceFile]);
    expect(plan?.requiresInteraction).toBe(false);
    expect(plan?.moduleBinding(slotOf(sourceFile))).toBeUndefined();
    for (const experimentalIR of [true, false]) {
      const { root } = await render(source, experimentalIR, (exports) => (exports.main as () => void)());
      expect(root.render(), `experimentalIR=${experimentalIR}`).toMatch(/^<body><p style="margin:0">local<\/p>/);
    }
  });

  it("classifies slots by checker type, so `| undefined` and aliased unions are censused", () => {
    const interaction = `
      host.addEventListener("click", () => {});
      local.style.background = "red";`;
    const forged = (declaration: string, extra = "") =>
      `${declaration}\nexport function main(tag: string): void {${DOM_BODY}${extra}
        slot = document.createElement(tag);
        slot = JSON.parse("{}");
      }`;
    for (const declaration of [
      "let slot: HTMLElement | undefined = undefined;",
      "type M = HTMLElement | null;\nlet slot: M = null;",
      "let slot: (HTMLElement) | null = null;",
    ]) {
      const dom = analyzeSource(forged(declaration), "forged.ts");
      expect(certifyIrStandaloneDomProgram(dom.checker, [dom.sourceFile])?.moduleBinding(slotOf(dom.sourceFile))).toBe(
        undefined,
      );
      const closed = analyzeSource(forged(declaration, interaction), "forged-interaction.ts");
      expect(certifyIrStandaloneDomProgram(closed.checker, [closed.sourceFile]), declaration).toBeUndefined();
    }
    const aliased = analyzeSource(
      `type M = HTMLElement | null;\nlet slot: M = null;\nexport function main(tag: string): void {${DOM_BODY}
        slot = document.createElement(tag);
        if (slot !== null) host.appendChild(slot);
      }`,
      "aliased.ts",
    );
    const plan = certifyIrStandaloneDomProgram(aliased.checker, [aliased.sourceFile]);
    expect(plan?.moduleBinding(slotOf(aliased.sourceFile))?.className).toBe("HTMLElement");
  });

  // #8169 review finding 1: an interaction plan whose callback owners the IR
  // selection leaves to the direct front end used to skip the dispatcher
  // reservation under IR-first ("not reserved before component sealing").
  it.each([
    ["a callback calling a module function", `count++; paint();`, ""],
    ["a callback calling a helper", `bump();`, `function bump(): void { count++; paint(); }`],
  ])("serves %s whichever front end compiles its owner", async (_label, callback, helper) => {
    const source = `
      let btn: HTMLElement | null = null;
      let count = 0;
      ${helper}
      function make(tag: string): HTMLElement { const e = document.createElement(tag); e.style.cssText = "m"; return e; }
      function paint(): void { if (btn !== null) { btn.textContent = "n" + count; btn.style.background = "c" + count; } }
      export function main(): void {
        const host = document.body; host.innerHTML = "";
        btn = make("button");
        if (btn !== null) { host.appendChild(btn); btn.addEventListener("click", () => { ${callback} }); }
        paint();
      }`;
    const { checker, sourceFile } = analyzeSource(source, "inter.ts");
    expect(certifyIrStandaloneDomProgram(checker, [sourceFile])?.requiresInteraction).toBe(true);
    for (const experimentalIR of [true, false]) {
      const { root } = await render(source, experimentalIR, (exports) => (exports.main as () => void)());
      expect(root.render()).toBe(`<body><button style="m;bg=c0">n0</button></body>`);
      root.children[0]!.click();
      root.children[0]!.click();
      expect(root.render(), `experimentalIR=${experimentalIR}`).toBe(
        `<body><button style="m;bg=c2">n2</button></body>`,
      );
    }
  });

  // #8169 review round 2: the plan certifies a listener only when the
  // callback resolver serves it, and refuses a source binding that occupies a
  // provider import name. Before, these were certified and then trapped on
  // click or failed provider validation at instantiation.
  const INTERACTION = (top: string, registration: string): string => `
    let count = 0;
    ${top}
    function paint(): void {}
    export function main(): void {
      const host = document.body; host.innerHTML = "";
      const b = document.createElement("i");
      b.style.cssText = "m"; b.style.background = "c"; b.textContent = "t";
      host.appendChild(b);
      ${registration}
    }`;
  it("certifies the interaction control of the refusals below", () => {
    const { checker, sourceFile } = analyzeSource(
      INTERACTION("", `b.addEventListener("click", () => { count++; paint(); });`),
      "control.ts",
    );
    expect(certifyIrStandaloneDomProgram(checker, [sourceFile])?.requiresInteraction).toBe(true);
  });
  it.each([
    ["an empty callback body", INTERACTION("", `b.addEventListener("click", () => {});`)],
    ["an expression-bodied callback", INTERACTION("", `b.addEventListener("click", () => paint());`)],
    ["a callback with a parameter", INTERACTION("", `b.addEventListener("click", (ev) => { count++; });`)],
    ["a value-returning callback", INTERACTION("", `b.addEventListener("click", () => count++);`)],
    ["an async callback", INTERACTION("", `b.addEventListener("click", async () => { count++; });`)],
    [
      "a slot written from a factory that can fall off its end",
      INTERACTION(
        `let btn: HTMLElement | null = null;
        function make(tag: string): HTMLElement { const e = document.createElement(tag); if (tag === "u") return e; }`,
        `btn = make("u"); if (btn !== null) { host.appendChild(btn); btn.addEventListener("click", () => { count++; }); }`,
      ),
    ],
    [
      "a function occupying a provider import name",
      `function Node_appendChild(): number { return 1; }\nexport function main(tag: string): void {${DOM_BODY}}`,
    ],
    [
      "a used variable occupying a provider import name",
      `let Element_set_innerHTML = 3;\nexport function main(tag: string): void {${DOM_BODY}\nlocal.textContent = "n" + Element_set_innerHTML;}`,
    ],
  ])("refuses %s at certification", async (_label, source) => {
    const { checker, sourceFile } = analyzeSource(source, "refused.ts");
    expect(certifyIrStandaloneDomProgram(checker, [sourceFile])).toBeUndefined();
    for (const experimentalIR of [true, false]) {
      const result = await compile(source, { fileName: "program.ts", target: "standalone", experimentalIR });
      const providerImports = WebAssembly.Module.imports(new WebAssembly.Module(result.binary!)).filter(
        ({ name }) => name === "Node_appendChild" || name === "HTMLElement_addEventListener",
      );
      expect(providerImports, `experimentalIR=${experimentalIR}`).toEqual([]);
    }
  });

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
    for (const experimentalIR of [true, false]) {
      const { root, result } = await render(source, experimentalIR, (exports) => {
        (exports.main as () => void)();
        (exports.extra as () => void)();
      });
      const compiled = result.irCompiledFuncs ?? [];
      expect(compiled.includes("main"), `IR keeps Calendar's main, experimentalIR=${experimentalIR}`).toBe(
        experimentalIR,
      );
      expect(compiled).not.toContain("extra");
      const button = root.children.find(({ tag }) => tag === "extra")!;
      button.click();
      expect(button.textContent, `experimentalIR=${experimentalIR}`).toBe("n0");
      const before = root.render();
      const calendarTarget = findElement(root, (element) => element.tag !== "extra" && element.hasListener("click"))!;
      calendarTarget.click();
      expect(root.render(), `Calendar click dispatches, experimentalIR=${experimentalIR}`).not.toBe(before);
    }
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
    for (const experimentalIR of [true, false]) {
      const { root } = await render(source, experimentalIR, (exports) => (exports.main as () => void)());
      expect(root.render(), `experimentalIR=${experimentalIR}`).toBe(`<body><div style="x">hi</div></body>`);
    }
  });
});

/** Compile for the standalone target, instantiate against a fake DOM root, and run `start`. */
async function render(
  source: string,
  experimentalIR: boolean,
  start: (exports: WebAssembly.Exports) => void,
): Promise<{ readonly root: FakeRoot; readonly result: CompileResult }> {
  const result = await compile(source, { fileName: "program.ts", target: "standalone", experimentalIR });
  expect(result.errors).toEqual([]);
  const root = new FakeRoot("body");
  const imports = buildCompiledImports(result, { dateNow: () => CLOCK_EPOCH_MS }, { domRoot: root });
  const { instance } = await WebAssembly.instantiate(result.binary!, imports);
  imports.setInstance?.(instance);
  start(instance.exports);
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
