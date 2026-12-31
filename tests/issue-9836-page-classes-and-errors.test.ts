// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9836) Each class of the page has a prototype of its own in a program, and an error that crosses twice is the same.
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { compileApart } from "./helpers/child-compile.js";
import { run } from "./helpers/web-page.js";

/** `NAMES` stands for code that finds members by names it has only at run time, whose objects are proxies. */
const program = (names: string): string => `
const own = (type, name) => Object.getOwnPropertyDescriptor(type.prototype, name);
const nameOf = (run) => { try { return run(); } catch (error) { return error.name; } };
const input = document.body.appendChild(document.createElement("input"));
class Mine extends HTMLElement { get title() { return "mine"; } }
customElements.define("my-own", Mine);
export function chain() {
  const mine = document.createElement("my-own");
  return [
    Object.getPrototypeOf(input) === HTMLInputElement.prototype, HTMLInputElement.prototype instanceof HTMLElement,
    Mine.prototype instanceof Node, input.constructor === HTMLInputElement, mine.constructor === Mine, mine.title,
    own(HTMLElement, "value"), typeof own(HTMLInputElement, "value").set, typeof own(Node, "appendChild").value,
    typeof own(XMLHttpRequest, "open").value, typeof own(HTMLDialogElement, "open").get,
    nameOf(() => HTMLInputElement.prototype.value), nameOf(() => document.contains(Node.prototype)),
  ].join();
}
export function patched() {
  const { open } = XMLHttpRequest.prototype, { focus } = HTMLElement.prototype, dialog = document.createElement("dialog");
  let seen = "";
  XMLHttpRequest.prototype.open = () => "mine";
  FormData.prototype.constructor = Mine;
  HTMLElement.prototype.focus = function () { seen += this.localName; focus.call(this); };
  input.focus();
  const out = [new XMLHttpRequest().open(), dialog.open, window.open === XMLHttpRequest.prototype.open];
  XMLHttpRequest.prototype.open = open;
  HTMLElement.prototype.focus = focus;
  input.focus();
  const request = new XMLHttpRequest();
  request.open("GET", "http://a.b/");
  out.push(request.readyState, seen, document.activeElement === input);
  return out.concat(new FormData().constructor === Mine, input.constructor === HTMLInputElement).join();
}
export function errors() {
  const mine = Object.freeze(new RangeError("mine")), given = new AbortController(), page = new AbortController();
  given.abort(mine);
  page.abort();
  const out = [given.signal.reason === mine, page.signal.reason === page.signal.reason, page.signal.reason.name];
  const changed = new Error("before");
  let seen;
  addEventListener("sent", (event) => { seen = event.detail; });
  const send = (detail) => { dispatchEvent(new CustomEvent("sent", { detail })); return seen; };
  out.push(send(changed) === changed);
  changed.message = "after";
  out.push(send(changed) === changed, seen.message);
  for (let count = 0; count < 250; count++) send(new Error(String(count)));
  out.push(given.signal.reason === mine);
  for (let count = 0; count < 50; count++) send(new Error(String(count)));
  out.push(given.signal.reason === mine, given.signal.reason.message, send(mine) === mine);
  return out.join();
}
export function values() {
  const data = new FormData(), into = [], out = [];
  data.append("a", "1");
  data.forEach(function (value, name) { this.push(name + value); }, into);
  input.setAttribute("size", 7n);
  out.push(into, input.getAttribute("size"), typeof big, big + 1n);
  addEventListener("number", ({ detail }) => { out.push(detail === -(2n ** 70n)); });
  dispatchEvent(new CustomEvent("number", { detail: -(2n ** 70n) }));
  return out.join();
}
export function windows() {
  const frame = document.body.appendChild(document.createElement("iframe")), inner = frame.contentWindow;
  return [inner.window === inner, inner === window, inner.document === frame.contentDocument, foreign.length].join();
}
${names}`;

const NAMES = `
export function replacedInWindow(name) {
  const out = [name in window];
  window[name] = { mine: 1 };
  out.push(name in window, window[name].mine);
  delete window[name];
  out.push(name in window);
  input.value = "x";
  out.push(input["VALUE".toLowerCase()], "VALUE".toLowerCase() in document.body);
  return out.join();
}`;

describe.each(["standalone", "linear"] as const)("#9836 classes and errors of the page on %s", (target) => {
  it.each(["", NAMES])("keeps them apart, and the same (%#)", { timeout: 240_000 }, async (names) => {
    const source = `const { big, foreign } = window;\n${program(names)}`;
    const result = await compileApart(source, { ir: true, target, allowJs: true, fileName: "page.js" });
    expect(result.errors).toEqual([]);
    const page = new JSDOM("", { url: "http://a.b/" });
    // The window of another origin shows no class.
    const foreign = Object.assign(Object.create(null), { length: 0 });
    Object.defineProperty(foreign, "window", { value: foreign });
    Object.assign(page.window, { big: 2n ** 64n, foreign });
    const { api } = run(result, {}, page);
    const answers = ["chain", "patched", "errors", "values", "windows"].map((name) => api[name]!());
    if (names) answers.push(api.replacedInWindow!("CompositionEvent"));
    const expected = [
      "true,true,true,true,true,mine,,function,function,function,function,TypeError,TypeError",
      "mine,false,false,1,input,true,true,true",
      "true,true,AbortError,true,true,after,true,false,mine,true",
      "a1,7,bigint,18446744073709551617,true",
      "true,false,true,0",
      "true,true,1,false,x,false",
    ];
    expect(answers).toEqual(expected.slice(0, answers.length));
  });
});

/** It names neither the class of its input nor a BigInt, and lives in an element of the page. */
const IN_ELEMENT = `
const root = document.body, input = root.appendChild(document.createElement("input"));
export function classes(name) {
  input.value = "typed";
  const { prototype } = input.constructor;
  let detail;
  root.addEventListener("sent", (event) => { detail = event.detail; });
  root.dispatchEvent(new CustomEvent("sent", { detail: HTMLElement.prototype }));
  const isSame = detail === HTMLElement.prototype;
  delete detail[name];
  return [
    input.constructor === HTMLElement, input.constructor.name, typeof Object.getOwnPropertyDescriptor(prototype, "value").get,
    new Image().constructor === Image, new Image().constructor.name, isSame, input instanceof HTMLElement,
  ].join();
}
export function given() {
  const isLinked = Headers.prototype === Object.getPrototypeOf(new Headers()), { get } = Headers.prototype;
  Headers.prototype.get = function (name) { return "patched " + get.call(this, name); };
  return [isLinked, new Headers({ a: "1" }).get("a"), HTMLElement.prototype instanceof Headers].join();
}
export function standIn(name) {
  window[name] = { mine: 1 };
  const { mine } = window[name];
  return [mine, delete window[name], window[name]?.mine].join();
}
export function kind(value) {
  let seen;
  root.addEventListener("kind", ({ detail }) => { seen = typeof detail === "bigint"; });
  root.dispatchEvent(new CustomEvent("kind", { detail: big }));
  return seen;
}`;

it("gives a program in an element classes of its own (#9836)", { timeout: 240_000 }, async () => {
  const source = `const { big } = window;\n${IN_ELEMENT}`;
  const result = await compileApart(source, { ir: true, target: "standalone", allowJs: true, fileName: "page.js" });
  expect(result.errors).toEqual([]);
  const { api, window } = run(result, { Headers, big: 5n });
  expect(api.classes!("click")).toBe("false,HTMLInputElement,function,false,HTMLImageElement,true,true");
  expect(typeof window.HTMLElement.prototype.click).toBe("function");
  expect(api.given!()).toBe("true,patched 1,false");
  expect(api.standIn!("FocusEvent")).toBe("1,true,");
  expect(api.kind!()).toBe(true);
});
