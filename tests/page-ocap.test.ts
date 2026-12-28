// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";
import { buildImports } from "../src/runtime.js";
import { PageHost, type PageOptions } from "../src/runtime/page-host.js";
import {
  DOCUMENT,
  WINDOW,
  START,
  REPLY,
  SEND,
  TAG,
  TAGS,
  operation,
  OPERATIONS,
  type PageRequest,
} from "../src/shared/contracts/page-abi.js";

// Exercise the public import directly, including operations no compiler should emit.
function bridge(options: PageOptions) {
  const { exchange } = new PageHost(options, () => undefined);
  let state = REPLY.none as number;
  const text = (value: string) => [TAG.text + TAGS * value.length, ...Array.from(value, (c) => c.charCodeAt(0))];
  const send = (
    op: PageRequest[0],
    id: number,
    name: string | { owner: number; method: string },
    ...args: (number | string)[]
  ) => {
    exchange(START - id * TAGS - operation(op) - state * OPERATIONS.length);
    state = REPLY.lost;
    const member = typeof name === "string" ? text(name) : [TAG.method + TAGS * name.owner, ...text(name.method)];
    [...member, ...args.flatMap((arg) => (typeof arg === "string" ? text(arg) : [arg]))].forEach(exchange);
    return exchange(SEND);
  };
  const handle = (word: number) => {
    expect(word % TAGS).toBe(TAG.object);
    return Math.floor(word / TAGS);
  };
  return { send, handle };
}

it("grants only own data and operations and never a host prototype", () => {
  let reads = 0;
  const api = {
    answer: () => true,
    get secret() {
      reads++;
      return 42;
    },
  };
  const globals = Object.assign(Object.create({ inherited: true }), { api, getWindow: () => globalThis });
  const { send, handle } = bridge({ pageGlobals: globals });
  expect(send("call", WINDOW + 1, "answer")).toBe(TAG.thrown);
  const grant = handle(send("global", 0, "api"));
  expect(grant).toBe(WINDOW + 1);
  expect(send("call", grant, "answer")).toBe(TAG.true);
  expect(send("call", grant, { owner: grant, method: "answer" })).toBe(TAG.thrown);
  expect(send("global", 0, "inherited")).toBe(TAG.undefined);
  expect(send("call", WINDOW, "getWindow")).toBe(TAG.null);
  expect(send("get", grant, "secret")).toBe(TAG.undefined);
  expect(reads).toBe(0);
  for (const id of [grant, WINDOW]) {
    expect(send("prototype", id, "")).toBe(TAG.null);
    for (const key of ["constructor", "__proto__", "prototype", "toString", "@@iterator"]) {
      expect(send("get", id, key)).toBe(TAG.undefined);
      expect(send("has", id, key)).toBe(TAG.false);
      expect(send("owns", id, key)).toBe(TAG.undefined);
      expect(send("call", id, key)).toBe(TAG.thrown);
      expect(send("set", id, key, TAG.true)).toBe(TAG.thrown);
    }
    for (const op of ["class", "members", "new", "define", "element", "delete", "instance", "settle"] as const)
      expect(send(op, id, "answer")).toBe(TAG.thrown);
  }
  expect(send("call", grant, "answer")).toBe(TAG.true);
});

it.each(["element", "shadow", "document"])("keeps the window private with a grant of type %s", (kind) => {
  const { window } = new JSDOM("<main><section></section><aside>outside</aside></main>");
  try {
    const section = window.document.querySelector("section")!;
    const root = kind === "shadow" ? section.attachShadow({ mode: "closed" }) : section;
    root.innerHTML = "<p>in</p>";
    const { send, handle } = bridge({
      domRoot: kind === "document" ? window.document : root,
      pageGlobals: { raw: () => window.document.querySelector("aside"), another: () => window },
    });
    for (const name of ["localStorage", "Image", "addEventListener", "setTimeout", "innerWidth", "Event", "fetch"]) {
      expect(send("global", 0, name)).toBe(TAG.undefined);
      expect(send("has", WINDOW, name)).toBe(TAG.false);
    }
    expect(send("call", WINDOW, "raw")).toBe(TAG.null);
    expect(send("call", WINDOW, "another")).toBe(TAG.null);
    expect(handle(send("get", WINDOW, "document"))).toBe(DOCUMENT);
    if (kind === "document") return;
    const body = handle(send("get", DOCUMENT, "body"));
    expect(send("get", body, "parentNode")).toBe(TAG.null);
    expect(send("get", body, "ownerDocument")).toBe(TAG.null);
    expect(send("call", DOCUMENT, "querySelector", "aside")).toBe(TAG.null);
    expect(send("call", DOCUMENT, "querySelector", "main p")).toBe(TAG.thrown);
    for (const tag of ["script", "style", "iframe", "img", "svg", "x-widget"])
      expect(send("call", DOCUMENT, "createElement", tag)).toBe(TAG.thrown);
    expect(send("set", body, "innerHTML", "<script></script>")).toBe(TAG.thrown);
    expect(send("call", body, "setAttribute", "onclick", "test")).toBe(TAG.thrown);
    const p = handle(send("call", DOCUMENT, "querySelector", "p"));
    const style = handle(send("get", p, "style"));
    expect(send("set", style, "cssText", "background:url(//example.org)")).toBe(TAG.thrown);
    expect(send("set", p, "textContent", "inside")).toBe(TAG.null);
    expect(root.textContent).toBe("inside");
    const foreign = window.document.createDocumentFragment();
    foreign.append(root.firstChild!);
    expect(send("set", p, "textContent", "changed")).toBe(TAG.thrown);
    expect(send("set", style, "background", "red")).toBe(TAG.thrown);
    expect(send("keys", p, "")).toBe(TAG.thrown);
    expect(foreign.textContent).toBe("inside");
    section.remove();
    expect(send("call", WINDOW, "raw")).toBe(TAG.null);
    expect(send("call", body, "appendChild", TAG.object + TAGS * body)).toBe(TAG.thrown);
    const created = handle(send("call", DOCUMENT, "createElement", "span"));
    expect(handle(send("call", body, "appendChild", TAG.object + TAGS * created))).toBe(created);
    expect(root.firstChild?.nodeName).toBe("SPAN");
  } finally {
    window.close();
  }
});

it("never inherits a trust opt-in or grants from the options prototype", () => {
  const { send } = bridge(Object.create({ pageAccess: "trusted", pageGlobals: { hidden: true } }));
  expect(send("global", 0, "hidden")).toBe(TAG.undefined);
  expect(send("global", 0, "constructor")).toBe(TAG.undefined);
  expect(send("get", DOCUMENT, "body")).toBe(TAG.thrown);
});

it("narrows host results and checks nested objects again", () => {
  const result = { method: () => true, constructor: () => true, nested: { read: () => true } };
  const { send, handle } = bridge({ pageGlobals: { get: () => result } });
  const id = handle(send("call", WINDOW, "get"));
  expect(send("get", id, "constructor")).toBe(TAG.undefined);
  expect(send("call", id, "method")).toBe(TAG.true);
  const nested = handle(send("get", id, "nested"));
  expect(send("call", nested, "read")).toBe(TAG.true);
  expect(send("set", nested, "read", TAG.false)).toBe(TAG.thrown);
  expect(send("prototype", nested, "read")).toBe(TAG.null);
  expect(result.nested.read()).toBe(true);
});

it("keeps all WebAssembly import namespaces free of inherited fields", () => {
  const imports = buildImports([]);
  for (const namespace of [imports, imports.env, imports.setInstance, imports.setExports]) {
    expect(Object.getPrototypeOf(namespace)).toBeNull();
    expect("constructor" in namespace).toBe(false);
  }
  imports.setInstance(
    new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])), imports),
  );
});
