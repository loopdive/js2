// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8169 (#8053 PR B) — program-level DOM certification: handle families from
// the lib-declared interface and module-slot certification by provenance.

import { describe, expect, it } from "vitest";

import { analyzeMultiSource, analyzeSource } from "../src/checker/index.js";
import { compile } from "../src/index.js";
import { certifyIrStandaloneDomProgram } from "../src/ir/dom-certification.js";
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
    expect(certifyIrStandaloneDomProgram(checker, [main])).toBeUndefined();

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
    expect(plan?.operation(call)).toMatchObject({ kind: "member-call", resultClass: "HTMLElement" });
    expect(plan?.handleType(checker.getTypeAtLocation(call))?.className).toBe("HTMLElement");
  });

  it("refuses a slot written with a non-DOM value", () => {
    const forged = MAIN.replace("slot = make(tag);", "slot = make(tag);\n  slot = JSON.parse(tag);");
    const { checker, main, helpers } = program({ "./main.ts": forged, "./helpers.ts": HELPERS });
    expect(certifyIrStandaloneDomProgram(checker, [main, helpers])).toBeUndefined();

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
    const userDocument = findNode(helpers, ts.isClassDeclaration);
    const libDocument = findNode(
      main,
      (node): node is ts.Identifier => ts.isIdentifier(node) && node.text === "document",
    );
    expect(plan?.handleType(checker.getTypeAtLocation(libDocument))?.className).toBe("Document");
    expect(plan?.handleType(checker.getTypeAtLocation(userDocument.name!))).toBeUndefined();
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
      const result = await compile(source, { fileName: "slot.ts", target: "standalone", experimentalIR });
      expect(result.errors).toEqual([]);
      const root = new FakeRoot("body");
      const imports = buildCompiledImports(result, {}, { domRoot: root });
      const { instance } = await WebAssembly.instantiate(result.binary!, imports);
      imports.setInstance?.(instance);
      (instance.exports.main as () => void)();
      expect(root.render(), `experimentalIR=${experimentalIR}`).toBe(`<body><div style="x">hi</div></body>`);
    }
  });
});

class FakeElement {
  readonly children: FakeElement[] = [];
  readonly style = { cssText: "" };
  textContent = "";
  private html = "";
  constructor(readonly tag: string) {}
  get innerHTML(): string {
    return this.html;
  }
  set innerHTML(value: string) {
    this.html = value;
    if (value === "") this.children.length = 0;
  }
  appendChild(child: FakeElement): FakeElement {
    this.children.push(child);
    return child;
  }
  contains(candidate: unknown): boolean {
    return candidate === this || this.children.some((child) => child.contains(candidate));
  }
  render(): string {
    const style = this.style.cssText ? ` style="${this.style.cssText}"` : "";
    return `<${this.tag}${style}>${this.textContent}${this.children.map((child) => child.render()).join("")}</${this.tag}>`;
  }
}

class FakeRoot extends FakeElement {
  get body(): FakeElement {
    return this;
  }
  createElement(tag: string): FakeElement {
    return new FakeElement(tag);
  }
}
