// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #8915: runs the files of examples/cloudflare-worker as they are. Only the
// `import` of the .wasm file, which Workers resolve and Node does not, is replaced.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const example = (name: string) =>
  readFileSync(new URL(`../examples/cloudflare-worker/${name}`, import.meta.url), "utf8");

describe("examples/cloudflare-worker", () => {
  let worker: { fetch(request: Request): Promise<Response> };

  beforeAll(async () => {
    const built = await compile(example("handler.ts"), { fileName: "handler.ts", target: "wasi", emulate: "node" });
    expect(built.success).toBe(true);
    const wasm = Buffer.from(built.binary).toString("base64");
    const source = example("worker.js").replace(
      'import handler from "./handler.wasm";',
      `const handler = new WebAssembly.Module(Buffer.from("${wasm}", "base64"));`,
    );
    worker = (await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`)).default;
  }, 120_000);

  const request = (path: string, body?: string) =>
    worker.fetch(new Request(`https://shop.example${path}`, body === undefined ? {} : { method: "POST", body }));

  it("answers with the module's response", async () => {
    const lines = [
      { id: "ü€", qty: 3 },
      { id: "b", qty: 1 },
    ];
    const response = await request("/discount", JSON.stringify({ lines }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ discounts: [{ id: "ü€", percent: 10 }] });
  });

  it("reads a body larger than one chunk", async () => {
    const lines = Array.from({ length: 1000 }, (_, i) => ({ id: `item${i}`, qty: i % 5 }));
    const { discounts } = await (await request("/discount", JSON.stringify({ lines }))).json();
    expect(discounts).toHaveLength(400);
  });

  it("passes the module's status on, and answers 500 when the module fails", async () => {
    expect((await request("/other")).status).toBe(404);
    expect((await request("/discount", "{bad")).status).toBe(500);
  });
});
