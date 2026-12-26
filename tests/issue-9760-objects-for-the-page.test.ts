// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9760) The page gets a copy of a program's object. Where it needs a text or a number, the object still says which.
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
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
  image.width = new Size(); out.push(image.width);
  for (const value of [Object.create(null), { toString() { throw new RangeError("mine"); } }])
    try { div.lang = value; out.push(div.lang); } catch (error) { out.push(error.name); }
  return out.join("|");
}
export function details() {
  let keys = "";
  addEventListener("sent", (event) => { keys = Object.keys(event.detail).join(); });
  dispatchEvent(new CustomEvent("sent", { detail: new Day("a") }));
  return keys;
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
}`;

describe.each(["standalone", "linear"] as const)("#9760 objects for the page on %s", (target) => {
  it("converts an object as the program does", { timeout: 240_000 }, async () => {
    const result = await compileApart(PROGRAM, { ir: true, target, allowJs: true, fileName: "page.js" });
    expect(result.errors).toEqual([]);
    const { api } = run(result, {}, new JSDOM(""));
    expect(api.texts!()).toBe("2020-01-01|inherited|own|[object Object]|7|TypeError|RangeError");
    expect(api.details!()).toBe("text");
    expect(api.replaced!()).toBe("inputinput,77,true");
  });
});
