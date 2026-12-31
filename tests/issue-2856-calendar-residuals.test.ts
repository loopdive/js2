// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#2856 Calendar residual lowering", () => {
  itAnswersAsNode([
    [
      "stores a uniform host-string literal table in the externref vec family",
      `export function install(sink: HTMLElement, index: number): void {
  const labels = ["SUN", "MON", "TUE"];
  sink.textContent = labels[index];
}`,
      {},
    ],
    [
      "keeps uniform string arrays on legacy in native strings",
      `export function pick(index: number): string {
  const labels = ["SUN", "MON", "TUE"];
  return labels[index];
}`,
      { pick: [-2.5] },
    ],
    [
      "rejects the unsupported mixed string-array shape before claim",
      `export function unsupported(): void { const labels = ["A", 1]; void labels; }`,
      { unsupported: [] },
    ],
    [
      "rejects the unsupported spread string-array shape before claim",
      `export function unsupported(): void { const base = ["B"]; const labels = ["A", ...base]; void labels; }`,
      { unsupported: [] },
    ],
    [
      "rejects the unsupported sparse string-array shape before claim",
      `export function unsupported(): void { const labels = ["A", , "B"]; void labels; }`,
      { unsupported: [] },
    ],
    [
      "rejects the unsupported annotated carrier string-array shape before claim",
      `export function unsupported(): void { const labels: string[] = ["A"]; void labels; }`,
      { unsupported: [] },
    ],
    [
      "rejects the unsupported callback use string-array shape before claim",
      `export function unsupported(): void { const labels = ["A"]; labels.map(() => "B"); }`,
      { unsupported: [] },
    ],
    [
      "lowers exact ambient Date snapshots through the synthetic host ABI",
      `export function stamp(): number {
  const snapshot = new Date();
  return snapshot.getFullYear() * 10000 + snapshot.getMonth() * 100 + snapshot.getDate();
}
export function direct(): number { return new Date().getFullYear(); }`,
      { stamp: [], direct: [] },
    ],
    [
      "uses the same host Date snapshot ABI in module init and function bodies",
      `let moduleYear = new Date().getFullYear();
export function years(): number {
  return moduleYear * 10000 + new Date().getFullYear();
}`,
      { years: [] },
    ],
    [
      "materializes the host Date ABI for a module-init-only snapshot",
      `let moduleYear = new Date().getFullYear();
export function years(): number { return moduleYear; }`,
      { years: [] },
    ],
    [
      "demotes a module-init-only snapshot when Date_new is occupied",
      `function Date_new(): number { return 1; }
let moduleYear = new Date().getFullYear();
export function years(): number { return moduleYear; }`,
      { years: [] },
    ],
    [
      "demotes a module-init-only snapshot when Date_getFullYear is occupied",
      `function Date_getFullYear(): number { return 1; }
let moduleYear = new Date().getFullYear();
export function years(): number { return moduleYear; }`,
      { years: [] },
    ],
    [
      "closes module-init callees when a Date import collision demotes the module",
      `function Date_new(): number { return 1; }
function helper(): number { return 7; }
let moduleYear = new Date().getFullYear() + helper();
export function years(): number { return moduleYear; }`,
      { years: [] },
    ],
    [
      "rejects Date constructor argument before claim",
      "export function snap(): number { const d = new Date(0); return d.getDate(); }",
      { snap: [] },
    ],
    [
      "rejects Date alias escape before claim",
      "export function snap(): number { const d = new Date(); const alias = d; return alias.getDate(); }",
      { snap: [] },
    ],
    [
      "rejects Date optional getter before claim",
      "export function snap(): number { const d = new Date(); return d?.getDate(); }",
      { snap: [] },
    ],
    [
      "keeps a shadowed Date constructor on local-class IR without installing the host-Date ABI",
      `class Date { getDate(): number { return 9; } }
export function snap(): number { const d = new Date(); return d.getDate(); }`,
      { snap: [] },
    ],
    [
      "keeps Date snapshots host-free in standalone",
      "export function snap(): number { const d = new Date(); return d.getFullYear(); }",
      { snap: [] },
    ],
    [
      "demotes an occupied Date_new name without partial imports",
      `function Date_new(): number { return 1; }
function snap(): number { const d = new Date(); return d.getDate(); }
export function caller(): number { return snap(); }`,
      { caller: [] },
    ],
    [
      "demotes an occupied Date_getDate name without partial imports",
      `function Date_getDate(): number { return 1; }
function snap(): number { const d = new Date(); return d.getDate(); }
export function caller(): number { return snap(); }`,
      { caller: [] },
    ],
    [
      "closes a connected mixed-getter collision before adding any Date import",
      `function Date_getMonth(): number { return 1; }
function month(): number { const d = new Date(); return d.getMonth(); }
function year(): number { const d = new Date(); return d.getFullYear(); }
export function caller(): number { return month() + year(); }`,
      { caller: [] },
    ],
    [
      "runs callback final demotion before mutating the Date import set",
      `type i32 = number;
function __make_callback(_id: i32, capture: object): object { return capture; }
export function install(target: EventTarget, sink: HTMLElement): number {
  target.addEventListener("tick", () => { sink.textContent = "tick"; });
  const d = new Date();
  return d.getDate();
}`,
      {},
    ],
  ]);
});
