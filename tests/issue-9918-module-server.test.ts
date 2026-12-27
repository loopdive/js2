// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9918 — examples/module-server: a program of plain files, followed by URL, checked, compiled whole and served.
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compileProgram, type Build } from "../examples/module-server/compile.js";
import { compileRemotely } from "../examples/module-server/compiler-client.js";
import { buildAndStore, handle, type ModuleServer, type Store } from "../examples/module-server/handler.js";
import { started } from "../examples/module-server/host.js";
import { loadProgram, sha256, type Program } from "../examples/module-server/program.js";
import { compileServer } from "../examples/module-server/server.js";

const ORIGIN = "https://modules.test";
const PACKAGE = "export const twice = (value: number): number => value * 2;\n";

async function site(changes: Record<string, string> = {}): Promise<Record<string, string>> {
  const map = {
    imports: { double: "../packages/double.ts" },
    integrity: { "/packages/double.ts": await sha256(PACKAGE) },
  };
  return {
    "/app/app.ts":
      'import { twice } from "double";\nimport { greet } from "./greet.js";\n' +
      "export function four(value: number): number { return twice(twice(value)); }\n" +
      "export function hello(name: string): string { return greet(name); }\n",
    "/app/greet.js": "export const greet = (name) => `Hello ${name}`;\n",
    "/app/modules.json": JSON.stringify(map),
    "/packages/double.ts": PACKAGE,
    ...changes,
  };
}

const readerOf = (files: Record<string, string>) => async (url: URL) =>
  url.origin === ORIGIN ? files[url.pathname] : undefined;

/** A server that keeps its builds in memory and compiles with `compile`. */
function serverOf(files: Record<string, string>, compile = compileProgram) {
  const stored = new Map<string, Uint8Array>();
  const store: Store = {
    get: async (name) => stored.get(name),
    put: async (name, content) => void stored.set(name, content),
  };
  const later: Promise<unknown>[] = [];
  const build = (program: Program, key: string, kind: Build) => buildAndStore(compile, store, program, key, kind);
  const server: ModuleServer = {
    compilerId: "test",
    store,
    build,
    optimizeLater: (program, key) => void later.push(build(program, key, "optimized")),
    read: readerOf(files),
    allowed: [`${ORIGIN}/`],
  };
  const get = (path: string) => handle(new Request(ORIGIN + path), server);
  return { get, stored, optimized: () => Promise.all(later) };
}

const load = (files: Record<string, string>) => loadProgram(new URL("/app/app.ts", ORIGIN), { read: readerOf(files) });

describe("#9918 following a program by URL", () => {
  it("takes a program whose packages have their hashes", async () => {
    const { files } = await load(await site());
    expect(Object.keys(files)).toHaveLength(3);
  });

  it("refuses a package that changed", async () => {
    await expect(load(await site({ "/packages/double.ts": `${PACKAGE}// changed` }))).rejects.toThrow(
      "does not have the hash",
    );
  });

  it("refuses a package without a hash", async () => {
    const map = JSON.stringify({ imports: { double: "../packages/double.ts" } });
    await expect(load(await site({ "/app/modules.json": map }))).rejects.toThrow("has no hash in modules.json");
  });

  it("refuses a package that imports a file of the app", async () => {
    const source = 'import "../app/greet.js";\n';
    const map = JSON.stringify({
      imports: { double: "../packages/double.ts" },
      integrity: { "/packages/double.ts": await sha256(source) },
    });
    const files = await site({ "/packages/double.ts": source, "/app/modules.json": map });
    await expect(load(files)).rejects.toThrow("imports a file of the app");
  });

  it("refuses import()", async () => {
    await expect(load(await site({ "/app/greet.js": 'import("./x.js");' }))).rejects.toThrow("uses import()");
  });

  it("leaves words that only look like imports alone", async () => {
    const text = "export const greet = (name) => 'import x from \"double\"' + name;\n";
    const { files } = await load(await site({ "/app/greet.js": text }));
    expect(Object.values(files)).toContain(text);
  });
});

describe("#9918 serving a program", () => {
  it("serves the quick build at once and the optimized one afterwards", async () => {
    const { get, stored, optimized } = serverOf(await site());
    const first = await get(`/m/${ORIGIN}/app/app.ts`);
    expect(await first.text()).toContain('as "four"');
    expect([first.status, first.headers.get("x-js2-build"), first.headers.get("x-js2-from")]).toEqual([
      200,
      "quick",
      "compiler",
    ]);
    await optimized();
    const second = await get(`/m/${ORIGIN}/app/app.ts`);
    expect([second.headers.get("x-js2-build"), second.headers.get("x-js2-from")]).toEqual(["optimized", "store"]);

    for (const name of [...stored.keys()].filter((each) => each.endsWith(".wasm"))) {
      const wasm = await get(`/wasm/${name}`);
      const { four, hello, ...others } = (await started(await wasm.arrayBuffer())) as Record<string, Function>;
      expect([four!(3), hello!("Ada"), others]).toEqual([12, "Hello Ada", {}]);
    }
  }, 120_000);

  it("gives a changed program another key", async () => {
    const keys = await Promise.all(
      [await site(), await site({ "/app/greet.js": "export const greet = (name) => name;\n" })].map(async (files) => {
        const { get, stored } = serverOf(files, async () => ({ binary: new Uint8Array(), exports: [] }));
        await get(`/m/${ORIGIN}/app/app.ts`);
        return [...stored.keys()][0];
      }),
    );
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("answers with the reason when a source is not allowed or does not compile", async () => {
    const { get } = serverOf(await site({ "/app/app.ts": "export const four = ;\n" }));
    const elsewhere = await get("/m/https://elsewhere.test/app.ts");
    expect([elsewhere.status, await elsewhere.text()]).toEqual([422, expect.stringContaining("not from an allowed")]);
    expect((await get(`/m/${ORIGIN}/app/app.ts`)).status).toBe(422);
  });
});

describe("#9918 the compile server", () => {
  let base: string;
  beforeAll(async () => {
    await new Promise<void>((resolve) => compileServer.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(compileServer.address() as AddressInfo).port}`;
  });
  afterAll(() => compileServer.close());

  it("is asked until a build is there, and passes on why there is none", async () => {
    const answers = [
      new Response(null, { status: 202 }),
      new Response(null, { status: 202 }),
      Response.json(["four"]),
      new Response(new Uint8Array([0, 97])),
    ];
    const program = { entry: "a.ts", files: {} };
    const compiled = await compileRemotely(async () => answers.shift()!, program, "a", "quick");
    expect(compiled).toEqual({ exports: ["four"], binary: new Uint8Array([0, 97]) });
    const failing = async () => new Response("no memory", { status: 422 });
    await expect(compileRemotely(failing, program, "a", "quick")).rejects.toThrow("no memory");
  });

  it("says that it is ready and knows no build that was not started", async () => {
    expect((await fetch(base)).status).toBe(200);
    expect((await fetch(`${base}/ab/quick`)).status).toBe(404);
    expect((await fetch(`${base}/ab/slow`)).status).toBe(404);
  });
});
