// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setImmediate as yieldToWorker } from "node:timers/promises";
import { componentWit, transpile } from "@bytecodealliance/jco";
import { afterEach, describe, expect, it } from "vitest";
import { bindComponentJspi, compile, compileMulti, type CompileResult } from "../src/index.js";

// Execute the actual component through jco, including canonical lowering and lifting.
async function instantiate(
  component: Uint8Array,
  imports: Record<string, unknown> = {},
  options?: CompileResult["componentJspi"],
) {
  const { files } = await transpile(component, { name: "test", instantiation: "async", base64Cutoff: 0, ...options });
  const url = "data:text/javascript;base64," + Buffer.from(files["test.js"]).toString("base64");
  const bindings = await import(/* @vite-ignore */ url);
  return bindings.instantiate((file: string) => WebAssembly.compile(files[file]), imports);
}

// Extraction assigns root:component/root. Everything in the world must match.
function surface(wit: string) {
  return wit.slice(wit.indexOf("{")).replace(/\s+/g, "");
}

// The pinned jco can extract these worlds. Exercise async tasks and cross-component copies
// with WASMTIME set to the Wasmtime binary on hosts with Component Model async support.
function invoke(component: Uint8Array, call: string, expected: string) {
  if (!process.env.WASMTIME) return;
  const dir = mkdtempSync(join(tmpdir(), "js2-linked-"));
  try {
    const path = join(dir, "linked.wasm");
    writeFileSync(path, component);
    const features =
      "gc=y,function-references=y,tail-call=y,exceptions=y,component-model-async=y,component-model-async-builtins=y,component-model-async-stackful=y";
    const output = execFileSync(process.env.WASMTIME, ["run", "-W", features, "--invoke", call, path], {
      encoding: "utf8",
      timeout: 30000,
    });
    expect(output.trim()).toBe(expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("Component Model on the IR path", () => {
  // Consecutive synchronous Wasm builds can starve Vitest's worker IPC. Give it
  // a turn to send batched test results and another to receive the acknowledgement.
  afterEach(async () => {
    await yieldToWorker();
    await yieldToWorker();
  });

  it("uses one checked world for WIT and the component, keeping the core usable", async () => {
    const source = `
      export interface Point { x: number; isReady: boolean; title: string }
      export function nextPoint(p: Point): Point { return {x:p.x+1, isReady: !p.isReady, title:p.title+"!"}; }
      export function echo(text: string): string {return text}
      export function plusOne(n: number): number {return n+1}
      export function isBig(n: number, x: boolean): boolean {return n>10 && x}
      export function reverse(a: number[]): number[] {return a.reverse()}
      export function maybe(s: string|null): string|null {return s}
      export function optionBool(a: boolean | undefined): boolean | undefined {return a}
      export function nested(a: Point[]): Point[] { return a }
      export function empty(): void {}
    `;
    const wit = { packageName: "example:test@1.2.3", worldName: "api" };
    const result = await compile(source, { component: true, wit });
    expect(result.errors).toEqual([]);
    expect(result.wit).toContain("package example:test@1.2.3;");
    expect(result.wit).toContain("world api {");
    expect(result.wit).toContain("export next-point: func(p: point) -> point;");
    expect(surface(await componentWit(result.component!))).toBe(surface(result.wit!));
    const plain = await compile(source, { ir: true, wit });
    expect(plain.wit).toBe(result.wit);
    expect(plain.component).toBeUndefined();
    expect(Buffer.from(plain.binary).equals(Buffer.from(result.binary))).toBe(true);
    expect(WebAssembly.validate(result.binary as BufferSource)).toBe(true);
    const api = await instantiate(result.component!);
    expect(api.plusOne(3.5)).toBe(4.5);
    expect(api.isBig(16, true)).toBe(true);
    expect(api.isBig(17, false)).toBe(false);
    expect(api.empty()).toBeUndefined();
    for (const text of ["", "a\0😊中", "ü".repeat(46000), "after growth"]) expect(api.echo(text)).toBe(text);
    expect([...api.reverse(new Float64Array([2, 4, 8]))]).toEqual([8, 4, 2]);
    for (const s of [undefined, "", "hello"]) expect(api.maybe(s)).toBe(s);
    for (const b of [undefined, true, false]) expect(api.optionBool(b)).toBe(b);
    const p = { x: 3, isReady: true, title: "Test" };
    expect(api.nextPoint(p)).toEqual({ x: 4, isReady: false, title: "Test!" });
    expect(api.nested([p, p])).toEqual([p, p]);
    expect(api.nested([])).toEqual([]);
  }, 90000);

  it("preserves absent numeric results, narrow implementations and thrown exceptions", async () => {
    const source = `
      export function maybe(x: number): number | undefined { return x < 0 ? undefined : x }
      export function present(x: number): number | null { return x }
      export function echo(s: string): string { if (s === "fail") throw new Error(s); return s }
    `;
    const result = await compile(source, { component: true });
    expect(result.errors).toEqual([]);
    const exportsOf = (binary: Uint8Array) =>
      WebAssembly.Module.exports(new WebAssembly.Module(binary as BufferSource)).map(({ name }) => name);
    const plain = await compile(source);
    expect(plain.success).toBe(true);
    expect(exportsOf(result.binary)).toEqual(expect.arrayContaining(exportsOf(plain.binary)));
    const api = await instantiate(result.component!);
    expect(api.maybe(0)).toBe(0);
    expect(api.maybe(-1)).toBeUndefined();
    expect(api.maybe(3)).toBe(3);
    expect(api.present(4)).toBe(4);
    expect(api.echo("ok")).toBe("ok");
    expect(() => api.echo("fail")).toThrow(WebAssembly.RuntimeError);
  }, 90000);

  it("joins variant payload slots and orders ok before err for WIT results", async () => {
    const result = await compile(
      `
      export type Choice = {tag:"empty"} | {tag:"num",val:number} | {tag:"text",val:string} | {tag:"flag",val:boolean}
      export function echoChoice(input:Choice):Choice {return input}
      export type Reply = {tag:"err", val: string} | {tag:"ok",val:number}
      export function reply(input:Reply):Reply {return input}
      export function getReply(x:number):Reply {if(x===-2)throw new Error("failed");return x<0 ? {tag:"err",val:"negative"} : {tag:"ok", val:x}}
    `,
      { component: true },
    );
    expect(result.errors).toEqual([]);
    expect(result.wit).toContain("variant choice {");
    expect(result.wit).toContain("result<f64, string>");
    expect(surface(await componentWit(result.component!))).toBe(surface(result.wit!));
    const api = await instantiate(result.component!);
    for (const choice of [
      { tag: "empty" },
      { tag: "num", val: -3.5 },
      { tag: "text", val: "a😊" },
      { tag: "flag", val: true },
    ])
      expect(api.echoChoice(choice)).toEqual(choice);
    expect(api.reply({ tag: "ok", val: 11 })).toBe(11);
    expect(() => api.getReply(-1)).toThrow("negative");
    expect(() => api.getReply(-2)).toThrow("failed");
    expect(api.getReply(5)).toBe(5);
  }, 90000);

  it("preserves scalar widths, tuples, Unicode scalars, enums and flags", async () => {
    const result = await compile(
      `
      type i8=number; type u16=number; type f32=number; type u64=bigint; type i64=bigint;
      type char=string; type Color="red"|"darkBlue";
      /** @witFlags */
      interface Modes { fast:boolean; safe:boolean }
      export function sum(x:i8,y:u16,z:f32):f32 {return x+y+z}
      export function unsigned(x:u64):u64{return x}
      export function signed(x:i64):i64{return x}
      export function echo(x:[char,Color,Modes]):[char,Color,Modes]{return x}
    `,
      { component: true },
    );
    expect(result.errors).toEqual([]);
    expect(result.wit).toContain("tuple<char, color, modes>");
    expect(result.wit).toContain("x: s8, y: u16, z: f32");
    const api = await instantiate(result.component!);
    expect(api.sum(-10, 65535, 0.125)).toBe(65525.125);
    expect(api.unsigned(18446744073709551615n)).toBe(18446744073709551615n);
    expect(api.signed(-9223372036854775808n)).toBe(-9223372036854775808n);
    const tuple = ["🚀", "dark-blue", { fast: true, safe: false }];
    expect(api.echo(tuple)).toEqual(tuple);
  }, 90000);

  it("passes borrowed handles, moves ownership once and drops unreturned resources", async () => {
    const result = await compile(
      `
      interface File {} type Own<T>=T; type Borrow<T>=T;
      export function pass(f:Own<File>):Own<File>{return f}
      export function read(f:Borrow<File>):number{return 3}
      export function consume(f:Own<File>):void{}
    `,
      { component: true },
    );
    expect(result.errors).toEqual([]);
    let dropped = 0;
    class File {
      [Symbol.dispose]() {
        dropped++;
      }
    }
    const api = await instantiate(result.component!, { file: { default: File } });
    const file = new File();
    expect(api.read(file)).toBe(3);
    expect(api.pass(file)).toBe(file);
    expect(dropped).toBe(0);
    api.consume(file);
    expect(dropped).toBe(1);
  }, 90000);

  it("keeps a component resource alive across calls, moves it and drops it", async () => {
    const provider = await compile(
      `
      /** @witResource */
      interface Counter { n:number }
      type Own<T>=T; type Borrow<T>=T;
      export function make(n:number):Own<Counter>{return {n}}
      export function inc(counter:Borrow<Counter>):number{return ++counter.n}
      export function move(counter:Own<Counter>):Own<Counter>{return counter}
    `,
      { component: true },
    );
    expect(provider.errors).toEqual([]);
    const { objects } = await instantiate(provider.component!);
    const counter = objects.make(3);
    expect(objects.inc(counter)).toBe(4);
    expect(objects.inc(counter)).toBe(5);
    const moved = objects.move(counter);
    expect(objects.inc(moved)).toBe(6);
    moved[Symbol.dispose]();
    expect(() => objects.inc(moved)).toThrow();

    const app = await compile(
      `
      interface Counter {}
      type Own<T>=T;type Borrow<T>=T;
      /** @witImport objects */
      declare function make(n:number):Own<Counter>;
      /** @witImport objects */
      declare function inc(counter:Borrow<Counter>):number;
      /** @witImport objects */
      declare function move(counter:Own<Counter>):Own<Counter>;
      export function run():number{const counter=make(3);inc(counter);inc(counter);return inc(move(counter))}
    `,
      { component: { link: { objects: provider.component! } } },
    );
    expect(app.errors).toEqual([]);
    expect(app.wit).not.toContain("import ");
    invoke(app.component!, "run()", "6");
  }, 120000);

  it("lowers a host interface and a free function and links both to one provider", async () => {
    const source = `
      /** @witImport env */
      declare function shout(x:string):string;
      /** @witImport */
      declare function twice(x:number):number;
      export function run(x:string):string {return shout(shout(x))+twice(2);}
    `;
    const host = await compile(source, { component: true });
    expect(host.errors).toEqual([]);
    const api = await instantiate(host.component!, {
      env: { shout: (s: string) => s.toUpperCase() + "!" },
      twice: { default: (x: number) => x * 2 },
    });
    expect(api.run("hi😊")).toBe("HI😊!!4");
    const provider = await compile(
      'export function shout(x:string):string{return x+"+";} export function twice(x:number):number{return x*2}',
      { component: true },
    );
    expect(provider.errors).toEqual([]);
    const link = { env: provider.component!, twice: provider.component! };
    const app = await compile(source, { component: { link } });
    expect(app.errors).toEqual([]);
    expect(await componentWit(app.component!)).not.toContain("import ");
    invoke(app.component!, 'run("hello")', '"hello++4"');
  }, 150000);

  it("uses a shared record in versioned host imports and component links", async () => {
    const point = "interface Point { x:number; name:string }";
    const source = `${point}
      /** @witImport acme:tools/env@1.2.3 */
      declare function change(p:Point):Point;
      export function run(p:Point):Point {return change(p)}
    `;
    const provider = await compile(point + " export function change(p:Point):Point{return {x:p.x+1,name:p.name}}", {
      component: true,
    });
    expect(provider.errors).toEqual([]);
    const app = await compile(source, { component: { link: { "acme:tools/env@1.2.3": provider.component! } } });
    expect(app.errors).toEqual([]);
    expect(app.wit).toContain("record point");
    invoke(app.component!, 'run({x:2,name:"hi"})', '{x: 3, name: "hi"}');
  }, 120000);

  it("resumes cancelled and successive timers through WASI poll, including a linked provider", async () => {
    const provider = await compile(
      `
      export async function run(n:number):Promise<number>{
        const start=Date.now();
        let count=0;
        const timer=setTimeout(()=>{count=100;},1);
        clearTimeout(timer);
        await new Promise<void>(resolve=>setTimeout(()=>{count++;resolve()},n));
        await new Promise<void>(resolve=>setTimeout(()=>{count++;resolve()},n));
        return Date.now()-start>=n?count:-1;
      }
    `,
      { component: true },
    );
    expect(provider.errors).toEqual([]);
    expect(provider.wit).toContain("import wasi:io/poll@0.2.0");
    expect(await componentWit(provider.component!)).toContain("import wasi:clocks/monotonic-clock@0.2.0");
    invoke(provider.component!, "run(10)", "2");
    const result = await compile(
      `
      /** @witImport */
      declare function run(n:number):Promise<number>;
      export async function go(n:number):Promise<number>{return (await run(n))+1}
    `,
      { component: { link: { run: provider.component! } } },
    );
    expect(result.errors).toEqual([]);
    expect(result.wit).toContain("import wasi:clocks/wall-clock@0.2.0");
    invoke(result.component!, "go(10)", "3");
  }, 150000);

  it("serializes JSPI calls per instance and releases the queue after rejection", async () => {
    let n = 0;
    const api = bindComponentJspi({
      async fail() {
        await Promise.resolve();
        n++;
        throw new Error("failed");
      },
      read() {
        return n;
      },
    });
    const first = api.fail();
    const second = api.read();
    await expect(first).rejects.toThrow("failed");
    await expect(second).resolves.toBe(1);
  });

  it("executes JSPI imports and UTF-8 copies across instances", async () => {
    const source = `
      /** @witImport env */
      declare function shout(x:string):Promise<string>;
      export async function run(x:string):Promise<string>{return (await shout(x))+".";}
    `;
    const host = await compile(source, { component: { jspi: true } });
    expect(host.errors).toEqual([]);
    expect(host.componentJspi).toEqual({ asyncMode: "jspi", asyncImports: ["env#shout"], asyncExports: ["run"] });
    expect(host.wit).toContain("export run: func(x: string) -> string;");
    const provider = await compile(
      'export async function shout(x:string):Promise<string>{return (await Promise.resolve(x))+"!"}',
      { component: { jspi: true } },
    );
    expect(provider.errors).toEqual([]);
    const linked = await compile(source, { component: { jspi: true, link: { env: provider.component! } } });
    expect(linked.errors).toEqual([]);
    expect(linked.componentJspi?.asyncImports).toEqual([]);
    invoke(linked.component!, 'run("Hé中🚀")', '"Hé中🚀!."');
    if ("Suspending" in WebAssembly) {
      const imports = {
        env: {
          shout: async (x: string) => {
            await new Promise((r) => setTimeout(r, 5));
            return x + "!";
          },
        },
      };
      for (const result of [host, linked]) {
        const api = bindComponentJspi<{ run: (v: string) => Promise<string> }>(
          await instantiate(result.component!, imports, result.componentJspi),
        );
        const values = ["", "A\0Ω中🚀", "火炬🚀".repeat(10000), "after growth"];
        const answers = await Promise.all(values.map((v) => api.run(v)));
        expect(answers).toEqual(values.map((v) => v + "!."));
      }
    }
  }, 180000);

  it("converts Promise rejection to the error arm and flattens async results", async () => {
    const app = await compile(
      `
      type Reply={tag:"ok",val:number}|{tag:"err",val:string};
      export async function run(x:number):Promise<Reply> {
        if(x<0) throw new Error("no");
        return {tag:"ok",val:await Promise.resolve(x)};
      }
    `,
      { component: true },
    );
    expect(app.errors).toEqual([]);
    expect(await componentWit(app.component!)).toContain("async func(x: f64) -> result<f64, string>");
    invoke(app.component!, "run(-1)", 'err("Error: no")');
    invoke(app.component!, "run(3)", "ok(3)");
  }, 90000);

  it.each(["Stream", "Future"])(
    "transfers Wit%s between independent async components",
    async (kind) => {
      const stream = kind === "Stream";
      const marker = `interface Wit${kind}<T>{read(): T${stream ? " | undefined" : ""}}`;
      const provider = await compile(
        `
      ${marker}
      export async function source():Promise<Wit${kind}<number>>{
        let i=0;return {read(){return ${stream ? "i<1000 ? ++i : undefined" : "42"}}}
      }
    `,
        { component: true },
      );
      expect(provider.errors).toEqual([]);
      expect(await componentWit(provider.component!)).toContain("async func() -> " + kind.toLowerCase() + "<f64>");
      const app = await compile(
        `
      ${marker}
      /** @witImport */
      declare function source():Promise<Wit${kind}<number>>;
      export async function run():Promise<number>{
        const reader=await source();
        ${stream ? "let sum=0; for(let i=0;i<1002;i++)sum+=reader.read()??0; return sum;" : "return reader.read();"}
      }
    `,
        { component: { link: { source: provider.component! } } },
      );
      expect(app.errors).toEqual([]);
      expect(await componentWit(app.component!)).toContain("export run: async func() -> f64");
      invoke(app.component!, "run()", stream ? "500500" : "42");
    },
    120000,
  );

  it("supports re-exports, escaped WIT names, and the 16-flat-parameter cutoff", async () => {
    const params = Array.from({ length: 17 }, (_, i) => "x" + i + ":number").join(", ");
    const result = await compileMulti(
      {
        "lib.ts": `export function f(${params}): number { return x0 + x16; }`,
        "entry.ts": 'export { f as list } from "./lib";',
      },
      "entry.ts",
      { component: true },
    );
    expect(result.errors).toEqual([]);
    expect(result.wit).toContain("export %list: func(");
    const api = await instantiate(result.component!);
    expect(api.list(...Array.from({ length: 17 }, (_, i) => i + 1))).toBe(18);
  });

  it("adapts a Preview 1 command and reports its real Preview 2 interfaces", async () => {
    const result = await compile('export function main(): void { console.log("ready") }', {
      target: "wasi",
      component: true,
    });
    expect(result.errors).toEqual([]);
    expect(result.wit).toBe(await componentWit(result.component!));
    expect(result.wit).toContain("import wasi:cli/stdout@");
    expect(result.wit).toContain("export wasi:cli/run@");
    expect(result.wit).not.toContain("wasi_snapshot_preview1");
  });

  it.each([
    ["export function f(x: any, y:number): number {return y}", "f.x"],
    ["export function f(x: string | number): void {}", "f.x"],
    ["export function f(x?: number): void {}", "fixed"],
    ["export function fooBar() {} export function foo_bar() {}", "foo-bar"],
    ["export interface R { child:R } export function use(r:R):void {}", "Recursive"],
    ["type NodeTuple=[NodeTuple];export function visit(n:NodeTuple):void{}", "Recursive"],
    ["/** @witImport */\nfunction foo(){} export function bar():void{foo()}", "declare function"],
    ["export const n = 1", "'n'"],
    ["interface File {} type Borrow<T>=T; export function f(x:Borrow<File>): Borrow<File>{return x}", "borrowed"],
  ])("rejects incomplete worlds for %s", async (source, reason) => {
    const result = await compile(source, { component: true });
    expect(result.success).toBe(false);
    expect(result.errors[0]?.message).toContain(reason);
    expect(result.binary.length).toBe(0);
    expect(result.component).toBeUndefined();
  });

  it.each([
    [{ target: "wasi" as const, wasiVersion: "0.3" as const, component: { jspi: true } }, "their own imports"],
    [{ libraryLink: "dynamic" as const }, "separate"],
    [{ target: "linear" as const }, "--target standalone"],
    [{ regExpLink: "separate" as const }, "separate"],
    [{ wit: { packageName: "bad/name:pkg" } }, "Invalid WIT package"],
    [{ target: "wasi" as const, wit: { worldName: "abc" } }, "its own WIT"],
  ] as const)("refuses incompatible requests %o", async (options, message) => {
    const result = await compile("export function f(): void {}", { component: true, ...options });
    expect(result.success).toBe(false);
    expect(result.errors[0]?.message).toContain(message);
    expect(result.component).toBeUndefined();
  });

  it("writes the component at the usual CLI path, without core-only sidecars", async () => {
    const dir = mkdtempSync(join(tmpdir(), "js2-component-"));
    try {
      const file = join(dir, "math.ts");
      writeFileSync(file, "export function addOne(n: number): number { return n+1 }");
      execFileSync(process.execPath, [
        "--import",
        "tsx",
        resolve("src/cli.ts"),
        file,
        "--component",
        "--wit-package",
        "demo:math",
        "--out",
        dir,
        "--quiet",
      ]);
      const bytes = readFileSync(join(dir, "math.wasm"));
      expect(await componentWit(bytes)).toContain("export add-one: func(n: f64) -> f64;");
      expect(readFileSync(join(dir, "math.wit"), "utf8")).toContain("package demo:math;");
      expect(readdirSync(dir)).not.toContain("math.imports.js");
      expect(readdirSync(dir)).not.toContain("math.d.ts");
      expect((await instantiate(bytes)).addOne(2)).toBe(3);
      const consumer = join(dir, "app.ts");
      writeFileSync(
        consumer,
        "/** @witImport */\ndeclare function addOne(n:number):number; export function run(n:number):number{return addOne(n)}",
      );
      const cli = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          resolve("src/cli.ts"),
          consumer,
          "--component-jspi",
          "--component-link",
          "add-one=" + join(dir, "math.wasm"),
          "--wit",
          "--out",
          dir,
          "--quiet",
        ],
        { encoding: "utf8" },
      );
      expect(cli.status, cli.stderr).toBe(0);
      expect(cli.stderr).not.toContain("bindings.invoke");
      expect(JSON.parse(readFileSync(join(dir, "app.jspi.json"), "utf8"))).toEqual({
        asyncMode: "jspi",
        asyncImports: [],
        asyncExports: [],
      });
      const linked = readFileSync(join(dir, "app.wasm"));
      expect(await componentWit(linked)).not.toContain("import ");
      invoke(linked, "run(1)", "2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90000);
});
