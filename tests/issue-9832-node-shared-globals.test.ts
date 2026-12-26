// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9832 — a program made for Node (`platform: "node"`) has the globals that Node shares with web pages, and no others of
// a page.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nodePartOf } from "../src/checker/node-library.js";
import { compile } from "../src/index.js";
import { runOnIrPath } from "./helpers/ir-path-program.js";

afterEach(() => vi.unstubAllEnvs());

const NODE = { platform: "node" } as const;

describe("#9832 the globals of a program made for Node", () => {
  it("run as in Node", { timeout: 300_000 }, async () => {
    const source = `
      const url = new URL("http://a.b/c?d=1");
      console.log(url.pathname, url.searchParams.get("d"), new TextEncoder().encode("é").length);
      setTimeout(() => console.log("timer"), 1);
      queueMicrotask(() => console.log("microtask"));`;
    expect(await runOnIrPath(source, NODE)).toEqual({ printed: "/c 1 2\nmicrotask\ntimer\n", errors: [] });
  });

  it("leave a page's names to the program", { timeout: 300_000 }, async () => {
    const source = `
      interface Node { kind: number }
      const node: Node = { kind: 1 };
      const name = "own";
      console.log(node.kind, name, typeof window, typeof document);`;
    expect(await runOnIrPath(source, NODE)).toEqual({ printed: "1 own undefined undefined\n", errors: [] });
  });

  it("are named by an error where js2 lacks them", { timeout: 120_000 }, async () => {
    vi.stubEnv("JS2WASM_DEFAULT_PATH", undefined);
    for (const [source, name] of [
      ["new WebSocket('ws://a.b');", "WebSocket"],
      ["fetch('http://a.b');", "fetch"],
      ["window.stop();", "window"],
    ]) {
      const { success, errors } = await compile(source!, NODE);
      expect(success).toBe(false);
      expect(errors.map(({ message }) => message).join()).toContain(`'${name}'`);
    }
  });
});

it("#9832 takes the types that the globals name, and none that only a page has", () => {
  const library = createRequire(import.meta.url).resolve("typescript/lib/lib.dom.d.ts");
  const part = nodePartOf(readFileSync(library, "utf8"));
  const declares = (name: string) => new RegExp(`^(?:interface|type|declare var) ${name}\\b`, "m").test(part);
  for (const name of ["URL", "Console", "RequestInit", "BodyInit"]) expect(declares(name), name).toBe(true);
  for (const name of ["Window", "Document", "Node", "HTMLElement", "name"]) expect(declares(name), name).toBe(false);
});
