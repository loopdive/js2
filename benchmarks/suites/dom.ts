import type { BenchmarkDef } from "../harness.js";
import { mockDocument, type MockElement } from "../page.js";

/**
 * DOM benchmarks measure the boundary-crossing overhead for DOM operations.
 *
 * WebAssembly cannot access the DOM directly, so a Wasm lane reaches its page
 * through the one import of the IR path (#9449).
 *
 * Note: These benchmarks use mock DOM objects since Node.js has no real DOM.
 * All lanes use the same ones. The JavaScript lane calls them without any
 * boundary, and only a Wasm lane keeps each element it has seen (`PageHost`).
 */

// ---------------------------------------------------------------------------
// JS baselines
// ---------------------------------------------------------------------------

function createElements(): void {
  const parent = mockDocument.createElement("div");
  for (let i = 0; i < 1000; i++) {
    const el = mockDocument.createElement("span");
    parent.appendChild(el);
  }
}

function setAttributes(): void {
  const elements: MockElement[] = [];
  for (let i = 0; i < 1000; i++) elements.push(mockDocument.createElement("div"));
  for (const el of elements) {
    el.setAttribute("id", "test");
    el.setAttribute("class", "item");
    el.setAttribute("data-index", "0");
    el.setAttribute("data-type", "node");
    el.setAttribute("title", "element");
  }
}

function readAttributes(): number {
  const elements: MockElement[] = [];
  for (let i = 0; i < 1000; i++) {
    const el = mockDocument.createElement("div");
    el.setAttribute("data-value", "test");
    elements.push(el);
  }
  let count = 0;
  for (const el of elements) {
    const v = el.getAttribute("data-value");
    if (v !== null && v.length > 0) count++;
  }
  return count;
}

function modifyText(): void {
  for (let i = 0; i < 1000; i++) {
    const el = mockDocument.createElement("span");
    el.textContent = "updated content";
  }
}

// ---------------------------------------------------------------------------
// Benchmark definitions
// ---------------------------------------------------------------------------

export const domBenchmarks: BenchmarkDef[] = [
  {
    name: "dom/create-elements",
    iterations: 100,
    // 1000 createElement + 1000 appendChild host calls.
    opsPerCall: 2000,
    // Uses extern class pattern for DOM
    source: `
declare class Document {
  createElement(tag: string): Element;
}
declare class Element {
  appendChild(child: Element): void;
}
declare const document: Document;

export function run(): number {
  const parent = document.createElement("div");
  for (let i = 0; i < 1000; i = i + 1) {
    const el = document.createElement("span");
    parent.appendChild(el);
  }
  return 0;
}`,
    js: createElements,
    usesPage: true,
  },
  {
    name: "dom/set-attributes",
    iterations: 100,
    // 1000 createElement + 5000 setAttribute host calls.
    opsPerCall: 6000,
    source: `
declare class Document {
  createElement(tag: string): Element;
}
declare class Element {
  setAttribute(name: string, value: string): void;
}
declare const document: Document;

export function run(): number {
  for (let i = 0; i < 1000; i = i + 1) {
    const el = document.createElement("div");
    el.setAttribute("id", "test");
    el.setAttribute("class", "item");
    el.setAttribute("data-index", "0");
    el.setAttribute("data-type", "node");
    el.setAttribute("title", "element");
  }
  return 0;
}`,
    js: setAttributes,
    usesPage: true,
  },
  {
    name: "dom/read-attributes",
    iterations: 100,
    // 1000 each of createElement / setAttribute / getAttribute.
    opsPerCall: 3000,
    source: `
declare class Document {
  createElement(tag: string): Element;
}
declare class Element {
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
}
declare const document: Document;

export function run(): number {
  let count = 0;
  for (let i = 0; i < 1000; i = i + 1) {
    const el = document.createElement("div");
    el.setAttribute("data-value", "test");
    const v = el.getAttribute("data-value");
    if (v !== null && v.length > 0) count = count + 1;
  }
  return count;
}`,
    js: readAttributes,
    usesPage: true,
  },
  {
    name: "dom/modify-text",
    iterations: 100,
    // 1000 createElement + 1000 textContent writes, matching the JS baseline
    // above.
    opsPerCall: 2000,
    source: `
declare class Document {
  createElement(tag: string): Element;
}
declare class Element {
  textContent: string;
}
declare const document: Document;

export function run(): number {
  for (let i = 0; i < 1000; i = i + 1) {
    const el = document.createElement("span");
    el.textContent = "updated content";
  }
  return 0;
}`,
    js: modifyText,
    usesPage: true,
  },
];
