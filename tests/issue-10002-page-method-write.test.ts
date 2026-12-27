// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10002) A program can keep a bound page method before it shadows the same name.
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";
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
    const { api } = run(await build(source + extra, "standalone", { allowJs: true, fileName: "page.js" }), {}, page);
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
