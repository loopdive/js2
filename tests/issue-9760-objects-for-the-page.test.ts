// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9760) The page gets a copy of a program's object. Where it needs a text or a number, the object still says which.
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { compileApart } from "./helpers/child-compile.js";
import { run } from "./helpers/web-page.js";

const PROGRAM = `
class Day { constructor(text) { this.text = text; } toString() { return this.text; } valueOf() { throw new TypeError("no number"); } }
class Size { valueOf() { return 7; } }
export function texts() {
  const div = document.createElement("div"), image = document.createElement("img");
  const out = [];
  div.innerHTML = new Day("2020-01-01"); out.push(div.innerHTML);
  image.setAttribute("alt", Object.create({ toString: () => "inherited" })); out.push(image.getAttribute("alt"));
  div.title = { toString: () => "own" }; out.push(div.title);
  div.id = {}; out.push(div.id);
  div.lang = { [Symbol.toPrimitive]: (hint) => hint }; out.push(div.lang);
  image.width = new Size(); out.push(image.width);
  for (const value of [Object.create(null), { toString() { throw new RangeError("mine"); } }])
    try { div.lang = value; out.push(div.lang); } catch (error) { out.push(error.name); }
  return out.join("|");
}
export function details() {
  let keys = "";
  addEventListener("sent", (event) => { keys = Object.keys(event.detail).join(); });
  dispatchEvent(new CustomEvent("sent", { detail: new Day("a") }));
  let word;
  addEventListener("back", (event) => { word = event.detail.toString() + event.detail.word; });
  dispatchEvent(new CustomEvent("back", { detail: { word: "a", toString() { return "T"; } } }));
  return keys + word;
}
export function replaced() {
  const input = document.body.appendChild(document.createElement("input"));
  const prototype = HTMLElement.prototype, { focus } = prototype, name = ["fo", "cus"].join("");
  let seen = "";
  prototype.focus = function () { seen += this.localName; };
  Object.defineProperty(prototype, "offsetHeight", { configurable: true, get: () => 77 });
  input.focus(); input[name]();
  prototype.focus = focus;
  input.focus();
  return [seen, input.offsetHeight, document.activeElement === input].join();
}
export function ownGlobals() {
  const out = [], { Headers: headers, Node: node } = globalThis, params = URLSearchParams;
  class Own { constructor() { this.mine = 1; } }
  out.push(headers === Headers, node === Node);
  const put = (name, value) => { globalThis[name] = value; };
  globalThis.Headers = globalThis.Node = Own; put("URLSearchParams", Own);
  out.push(new Headers({}).mine, new Node().mine, new URLSearchParams().mine, globalThis.Headers === Own);
  globalThis.Headers = headers; globalThis.Node = node; put("URLSearchParams", params);
  out.push(Headers === headers, document.body instanceof Node);
  if (!globalThis.IntersectionObserver) globalThis.IntersectionObserver = Own;
  Object.assign(globalThis, { fetch: () => "mine" });
  out.push(new IntersectionObserver().mine, fetch("/x"));
  return out.join();
}
let chunk = "";
export function givenAway() {
  const whole = new Uint8Array([1, 2, 3, 4]), part = new Uint8Array(whole.buffer, 0, 3), kept = new Uint8Array([5]);
  const stream = new ReadableStream({ type: "bytes", start(controller) { controller.enqueue(part); } });
  new Blob([kept]);
  stream.getReader().read().then(({ done, value }) => { chunk = [done, ...value].join(); });
  return [whole.length, part.length, kept.length].join();
}
export const read = () => chunk;
export function iterated() {
  const headers = new Headers({ a: "1" }), out = [];
  headers.append("b", "2");
  for (const [name, value] of headers) out.push(name + value);
  for (const [name, value] of headers.entries()) out.push(name + value);
  out.push([...headers.keys()], Array.from(headers.values()), new Map(headers).size);
  out.push(new URLSearchParams("x=1").entries().next().value, headers.keys().map((name) => name + name).toArray());
  out.push(new Headers(headers.entries()).get("b"), [...new Map([[1, 2]]).keys()]);
  out.push([Symbol.iterator in Object(headers), typeof headers[Symbol.iterator], typeof document.body[Symbol.iterator]]);
  return out.join();
}`;

describe.each(["standalone", "linear"] as const)("#9760 objects for the page on %s", (target) => {
  it("converts an object as the program does", { timeout: 240_000 }, async () => {
    const result = await compileApart(PROGRAM, { ir: true, target, allowJs: true, fileName: "page.js" });
    expect(result.errors).toEqual([]);
    const { api } = run(result, { ReadableStream }, new JSDOM(""));
    expect(api.texts!()).toBe("2020-01-01|inherited|own|[object Object]|string|7|TypeError|RangeError");
    expect(api.details!()).toBe("textTa");
    expect(api.replaced!()).toBe("inputinput,77,true");
    expect(api.ownGlobals!()).toBe("true,true,1,1,1,true,true,true,1,mine");
    expect(api.iterated!()).toBe("a1,b2,a1,b2,a,b,1,2,2,x,1,aa,bb,2,1,true,function,undefined");
    expect(api.givenAway!()).toBe("0,0,1");
    await vi.waitFor(() => expect(api.read!()).toBe("false,1,2,3"));
  });
});
