// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7161: a Proxy as an argument stays one, also where every other call passes an instance.
import { rowsAgreeWithNode, runRows } from "../helpers/rows-in-one-module.js";

const BRAND = `class C { #v; x = 1; static has(o) { return #v in o; } }
function t(label, o) {
  let s = label + " " + String(o === null);
  try { s += " " + String(C.has(o)); } catch (e) { s += " threw"; }
  return s + ";";
}
`;

const CASES: Record<string, string> = {
  "the issue program: Proxy over a class instance": `${BRAND}function run() { return t("proxyInst", new Proxy(new C(), {})); }`,
  "Proxy over a Map": `${BRAND}function run() { return t("map", new Proxy(new Map(), {})); }`,
  "Proxy over a Date": `${BRAND}function run() { return t("date", new Proxy(new Date(0), {})); }`,
  "Proxy.revocable(...).proxy": `${BRAND}function run() { return t("rev", Proxy.revocable(new C(), {}).proxy); }`,
  "two call sites, a Proxy and a plain instance": `${BRAND}function run() { return t("p", new Proxy(new C(), {})) + t("c", new C()); }`,
  "two call sites, both Proxies": `${BRAND}function run() { return t("a", new Proxy(new C(), {})) + t("b", new Proxy(new C(), {})); }`,
  "a Proxy site and a number site, Proxy first": `class C { x = 1; }
function t(o) { return typeof o + ":" + String(o === null) + ":" + (typeof o === "object" ? String(o.x) : "-") + ";"; }
function run() { return t(new Proxy(new C(), {})) + t(5); }`,
  "a Proxy site and a number site, number first": `class C { x = 1; }
function t(o) { return typeof o + ":" + String(o === null) + ";"; }
function run() { return t(5) + t(new Proxy(new C(), {})); }`,
  "a Proxy site and a boolean site, Proxy first": `class C { x = 1; }
function t(o) { return typeof o + ":" + String(o === null) + ";"; }
function run() { return t(new Proxy(new C(), {})) + t(true); }`,
  "a Proxy site and a boolean site, boolean first": `class C { x = 1; }
function t(o) { return typeof o + ":" + String(o === null) + ";"; }
function run() { return t(false) + t(new Proxy(new C(), {})); }`,
  "a Proxy site and a number site, typeof only": `class C { x = 1; }
function t(o) { return typeof o + ":" + String(o === null) + ";"; }
function run() { return t(new Proxy(new C(), {})) + t(5); }`,
  "a Proxy passed through a variable": `${BRAND}function run() { const p = new Proxy(new C(), {}); return t("var", p); }`,
  "a plain instance stays the narrowed struct": `${BRAND}function run() { return t("c", new C()); }`,
  '"x" in proxy and proxy.x inside the callee': `class C { x = 1; }
function t(o) { return String(o === null) + String("x" in o) + String("y" in o) + String(o.x); }
function run() { return t(new Proxy(new C(), {})); }`,
  '"x" in proxy and proxy.x run the traps inside the callee': `class C { x = 1; }
function t(o) { return String(o === null) + String("x" in o) + String(o.x); }
function run() { return t(new Proxy(new C(), { has() { return false; }, get() { return 7; } })); }`,
  "controls: Proxy over {}, [] and a function": `function t(o) { return String(o === null) + typeof o + ";"; }
function run() { return t(new Proxy({}, {})) + t(new Proxy([], {})) + t(new Proxy(function () {}, {})); }`,
  'control: "x" in a Proxy over an object literal': `function t(o) { return String("x" in o) + String(o.x); }
function run() { return t(new Proxy({ x: 1 }, {})); }`,
};

rowsAgreeWithNode(runRows(CASES), { compile: { skipSemanticDiagnostics: true } });
