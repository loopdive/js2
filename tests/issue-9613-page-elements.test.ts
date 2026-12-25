// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9613) A program on the IR path has elements of its own, listener objects, names of elements found at run time and
// the fixed values of the page's classes, on both backends.
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";
import { build, run } from "./helpers/web-page.js";

// A compile keeps the worker busy for seconds; its reports need a turn.
afterEach(() => new Promise((resolve) => setImmediate(resolve)));

const PROGRAM = `
const log: string[] = [];
class Own extends HTMLElement {
  static get observedAttributes() { return ["a"]; }
  n = 1;
  parts = new Map<string, number>();
  constructor() { super(); log.push("new " + this.localName); }
  connectedCallback() { log.push("in"); this.textContent = "hi"; }
  disconnectedCallback() { log.push("out"); }
  attributeChangedCallback(name: string, was: string | null, now: string) { log.push([name, was, now].join("/")); }
}
class Sent extends Event { extra = 3; constructor() { super("sent"); } }
const flush = (): string => log.splice(0).join();

export function elements(): string {
  customElements.define("x-own", Own);
  document.body.innerHTML = "<x-own a=1></x-own>";
  const parsed = document.body.firstElementChild as Own;
  const made = new Own();
  made.setAttribute("a", "2");
  document.body.append(made);
  made.remove();
  log.push(String(customElements.get("x-own") === Own), String(parsed instanceof Own), String(made.parts.size + made.n));
  return flush();
}
export function listeners(): string {
  const button = document.createElement("button");
  const object = { k: 1, handleEvent(event: Event) { log.push(this.k + event.type + (event as Sent).extra); } };
  button.addEventListener("sent", object);
  button.dispatchEvent(new Sent());
  object.k = 2;
  button.dispatchEvent(new Sent());
  button.removeEventListener("sent", object);
  button.dispatchEvent(new Sent());
  button.addEventListener("ping", () => { log.push("once"); }, { once: true });
  button.dispatchEvent(new Event("ping"));
  button.dispatchEvent(new Event("ping"));
  return flush();
}
export function names(): string {
  const element = document.createElement("p") as unknown as Record<string, unknown>;
  const name = ["cl", "assName"].join("");
  const own = { is: "own" };
  element[name] = "z";
  element["_" + name] = own;
  return [element.className, element[name], element["_" + name] === own].join();
}
export function statics(): string {
  return [Node.ELEMENT_NODE, window.Node.COMMENT_NODE, globalThis.document === document].join();
}
`;

describe("(#9613) a program's own elements", () => {
  it.each(["standalone", "linear"] as const)("work on the %s backend", { timeout: 240_000 }, async (target) => {
    const { api } = run(await build(PROGRAM, target), {}, new JSDOM("<body></body>"));
    expect(api.elements!()).toBe("new x-own,a//1,in,new x-own,a//2,in,out,true,true,1");
    expect(api.listeners!()).toBe("1sent3,2sent3,once");
    expect(api.names!()).toBe("z,z,true");
    expect(api.statics!()).toBe("1,8,true");
  });
});
