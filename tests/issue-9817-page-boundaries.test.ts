// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";
import { DomSubtree } from "../src/runtime/dom-containment.js";

it("rechecks the root and a retained node after each move", () => {
  const { window } = new JSDOM("<main><section><p>in</p></section><b>out</b></main>");
  const { document } = window;
  const root = document.querySelector("section")!;
  const text = document.querySelector("p")!.firstChild!;
  const outside = document.querySelector("b")!;
  const part = new DomSubtree(root);
  const check = () => [root, text, outside, document].map((node) => part.holds(node));
  expect(check()).toEqual([true, true, false, false]);
  outside.append(text);
  expect(check()).toEqual([true, false, false, false]);
  const fragment = document.createDocumentFragment();
  fragment.append(text);
  expect(check()).toEqual([true, true, false, false]);
  fragment.append(root);
  expect(part.holds(text)).toBe(false);
  root.append(text);
  root.remove();
  const peer = document.createElement("i");
  expect(part.holds(peer)).toBe(true);
  document.body.append(root, peer);
  expect(part.holds(peer)).toBe(false);
  expect(check()).toEqual([true, true, false, false]);
  const whole = new DomSubtree(document);
  expect([root, text, outside, fragment].every((node) => whole.holds(node))).toBe(true);
  window.close();
});

it("follows shadow hosts above both the supplied root and the queried node", () => {
  const { window } = new JSDOM("<div></div><aside></aside>");
  const { document } = window;
  const host = document.querySelector("div")!;
  const other = document.querySelector("aside")!;
  const shadow = host.attachShadow({ mode: "closed" });
  const inner = document.createElement("section");
  const child = document.createTextNode("inside");
  inner.attachShadow({ mode: "open" }).append(child);
  shadow.append(inner);
  const part = new DomSubtree(shadow);
  expect(part.holds(child)).toBe(true);
  expect(part.holds(host)).toBe(false);
  expect(part.holds(other)).toBe(false);
  other.append(inner);
  expect(part.holds(child)).toBe(false);
  inner.remove();
  expect(part.holds(child)).toBe(true);
  window.close();
});
