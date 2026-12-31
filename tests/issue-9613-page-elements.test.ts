// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9613) A program on the IR path has elements of its own, listener objects, names of elements found at run time and
// the fixed values of the page's classes, on both backends.
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { compileApart } from "./helpers/child-compile.js";
import { run } from "./helpers/web-page.js";

const PROGRAM = `
const log: string[] = [];
class Own extends HTMLElement {
  static get observedAttributes() { return ["a"]; }
  n = 1;
  get title() { return "own title"; }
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
  log.push(String(customElements.get("x-own") === Own), String(parsed instanceof Own), String(made.parts.size + made.n), made.title);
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
  element.options = own;
  return [element.className, element[name], element["_" + name] === own, element.options === own].join();
}
class Refused extends HTMLElement {}
class OfWindow extends window.HTMLElement { n = 5; }
export function definitions(): string {
  for (const attempt of [() => customElements.define("refused", Refused), () => new Refused()])
    try { attempt(); } catch { log.push("refused"); }
  document.body.innerHTML = "<x-late></x-late>";
  const late = document.body.firstElementChild as OfWindow;
  customElements.define("x-late", OfWindow);
  log.push(String(late.n));
  document.body.innerHTML = "<x-late></x-late>";
  log.push(String((document.body.firstElementChild as OfWindow).n));
  return flush();
}
const prototype = Element.prototype as any;
export function prototypes(): string {
  (CustomEvent as any).made = () => "stub";
  log.push((CustomEvent as any).made(), String("title" in Element.prototype), String("title" in HTMLElement.prototype));
  prototype.hello = function () { return "hi " + this.localName; };
  const made = [document.createElement("p"), document.createElement("x-late")] as any[];
  return [...log.splice(0), ...made.map((element) => element.hello()), "adoptedStyleSheets" in Document.prototype, "append" in Document.prototype].join();
}
export function optionsOfFunction(): string {
  const once = Object.assign(() => { log.push("once"); }, { once: true });
  const button = document.createElement("button");
  button.addEventListener("ping", once, once);
  button.dispatchEvent(new Event("ping"));
  button.dispatchEvent(new Event("ping"));
  return flush();
}
const own = { Image: document.createElement("img") };
export function statics(): string {
  own.Image.alt = "alt";
  return [Node.ELEMENT_NODE, window.Node.COMMENT_NODE, globalThis.document === document, own.Image.alt].join();
}
`;

/** An element's object is a proxy, so a derived class gets one from `super()`, wherever its constructor calls that. */
const PROXY_FROM_SUPER = `
class Base { n = 1; constructor() { return new Proxy(this, {}); } add(n: number) { this.n += n; } }
class InTry extends Base { constructor() { try { super(); } finally {} this.add(2); } }
class Never extends Base { constructor(calls: boolean) { if (calls) super(); } }
export function proxies(): string {
  let thrown = "";
  try { new Never(false); } catch (error) { thrown = (error as Error).name; }
  return [new InTry().n, new Never(true).n, thrown].join();
}
`;

describe("(#9613) a program's own elements", () => {
  it.concurrent.each(["standalone", "linear"] as const)(
    "work on the %s backend",
    { timeout: 240_000 },
    async (target) => {
      const result = await compileApart(PROGRAM + PROXY_FROM_SUPER, { ir: true, target });
      expect(result.errors).toEqual([]);
      const page = new JSDOM("<body></body>");
      // Read the native prototype chain before giving the page to the program.
      const nativeTitles = ["title" in page.window.Element.prototype, "title" in page.window.HTMLElement.prototype];
      expect(nativeTitles).toEqual([false, true]);
      const { api } = run(result, {}, page);
      expect(api.proxies!()).toBe("3,1,ReferenceError");
      expect(api.elements!()).toBe("new x-own,a//1,in,new x-own,a//2,in,out,true,true,1,own title");
      expect(api.listeners!()).toBe("1sent3,2sent3,once");
      expect(api.names!()).toBe("z,z,true,true");
      expect(api.statics!()).toBe("1,8,true,alt");
      expect(api.definitions!()).toBe("refused,refused,out,5,5");
      expect(api.prototypes!()).toBe(["stub", ...nativeTitles, "hi p", "hi x-late", false, true].join());
      expect(api.optionsOfFunction!()).toBe("once");
    },
  );
});
