// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10002) A program can keep a bound page method before it shadows the same name.
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";
import { takesValue } from "../src/runtime/page-values.js";
import { build, run } from "./helpers/web-page.js";

const source = `
export function shadow() {
  const element = document.body;
  const remove = element.removeAttribute.bind(element);
  element.setAttribute("first", "a");
  element.setAttribute("second", "b");
  let calls = 0;
  element.removeAttribute = (name) => {
    if (++calls === 1) remove(name);
  };
  element.removeAttribute("first");
  const after = element.hasAttribute("first");
  element.removeAttribute = null;
  remove("second");
  return [calls, after, element.hasAttribute("second"), element.removeAttribute === null].join();
}
export function borrow() {
  const other = document.createElement("div");
  const set = document.body.setAttribute;
  set.call(other, "data-borrowed", "yes");
  return other.getAttribute("data-borrowed");
}
export function replace() {
  try { document.body.removeAttribute = null; } catch (error) { return error.name; }
  return "succeeded";
}
export function event() {
  const el = document.createElement("button");
  let called = 0;
  el.onclick = () => { called++; };
  el.click();
  el.onclick = null;
  el.click();
  return called;
}
`;

const dynamic = `export const read = (key) => typeof document.body[key];`;
const prototypes = `export const has = () => String("removeAttribute" in Element.prototype);`;

it.each([
  ["static", ""],
  ["dynamic", dynamic],
  ["with prototypes", dynamic + prototypes],
])("keeps a bound page method callable after replacement (%s)", { timeout: 240_000 }, async (_, extra) => {
  const page = new JSDOM("<body></body>");
  const original = page.window.document.body.removeAttribute;
  try {
    const compiled = await build(source + extra, "standalone", { allowJs: true, fileName: "page.js" });
    const { api } = run(compiled, {}, page);
    if (!extra.includes(prototypes)) {
      for (const kind of ["own", "inherited", "sealed"]) {
        const locked = new JSDOM("<body></body>");
        try {
          const el = locked.window.document.body;
          const owner = kind === "own" ? el : locked.window.Element.prototype;
          if (kind === "sealed") Object.preventExtensions(el);
          else Object.defineProperty(owner, "removeAttribute", { value: el.removeAttribute, writable: false });
          const guest = run(compiled, {}, locked);
          if (kind === "sealed" && extra === dynamic) {
            expect(guest.api.borrow!()).toBe("yes");
            expect(el.hasAttribute("data-borrowed")).toBe(false);
          }
          expect(guest.api.replace!()).toBe("TypeError");
          expect(el.removeAttribute).toBe(locked.window.Element.prototype.removeAttribute);
        } finally {
          locked.window.close();
        }
      }
    }
    expect(api.shadow!()).toBe("1,false,false,true");
    expect(page.window.document.body.removeAttribute).toBe(original);
    expect(Object.hasOwn(page.window.document.body, "removeAttribute")).toBe(false);
    expect(api.event!()).toBe(1);
    if (extra) expect(api.read!("removeAttribute")).toBe("object");
    if (extra.includes(prototypes)) expect(api.has!()).toBe("true");
  } finally {
    page.window.close();
  }
});

it("checks a method write without reading the tag or unrelated accessors", () => {
  let reads = 0;
  const holder = {
    get [Symbol.toStringTag]() {
      reads++;
      return "Object";
    },
    get onclick() {
      reads++;
      return () => {};
    },
    removeAttribute() {},
  };
  expect(takesValue(holder, "removeAttribute")).toBe(false);
  expect(takesValue(holder, "onclick")).toBe(true);
  expect(takesValue(holder, "absent")).toBe(false);
  expect(reads).toBe(0);
  Object.preventExtensions(holder);
  expect(takesValue(holder, "removeAttribute")).toBe(false);
  expect(takesValue(holder, "absent")).toBe(true);
  expect(takesValue(holder, "")).toBe(true);
  expect(takesValue(holder, "", true)).toBe(false);
  expect(reads).toBe(0);
  for (const tag of ["Storage", "DOMStringMap"]) {
    expect(takesValue({ [Symbol.toStringTag]: tag }, "", true)).toBe(true);
  }
});
