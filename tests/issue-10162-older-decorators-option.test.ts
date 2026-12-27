// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10162) With `experimentalDecorators` the decorators of TypeScript files are TypeScript's older ones: each program
// answers what node does with the JavaScript that TypeScript makes of it.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

const LOG = `
const log: string[] = [];
const show = (value: unknown): string => typeof value === "function" ? "class " + value.name : typeof value;
const keys = (value: unknown): string => typeof value === "object" ? Object.keys(value!).sort().join("/") : String(value);
function d(tag: string) {
  log.push("evaluates " + tag);
  return (target: any, key?: any, last?: any): any => {
    log.push([tag, show(target), String(key), keys(last)].join());
  };
}
`;

const PROGRAMS: Readonly<Record<string, string>> = {
  "the order and the arguments": `${LOG}
    const name = "computed" + 1;
    @d("class") @d("inner") class C {
      @d("static field") static s = 1;
      @d("field") f: number = 2;
      constructor(@d("constructor's parameter") a?: number, @d("second") b?: string) {}
      @d("static method") static t(): void {}
      @d("method") m(this: C, @d("parameter") a: number, @d("other") @d("same") b?: number): void {}
      @d("getter") get g(): number { return 1; }
      @d("setter") set h(value: number) {}
      @d("accessor") accessor a = 1;
      @d("computed") [name]() {}
      @d("literal") "a b"() {}
      @d("declared") declare later: string;
    }
    export const run = (): string => log.join(";");`,
  "descriptors that decorators answer": `
    function twice(target: any, key: string, descriptor: PropertyDescriptor): PropertyDescriptor {
      const { value } = descriptor;
      return { ...descriptor, value(this: any, ...values: any[]) { return value.apply(this, values) * 2; } };
    }
    const hidden = (target: any, key: string, descriptor: PropertyDescriptor) => { descriptor.enumerable = true; };
    const column = (target: any, key: string) => { (target.columns ??= []).push(key); };
    class C {
      @column id = 1;
      @column title!: string;
      @twice @twice sum(a: number, b: number): number { return a + b + this.id; }
      @hidden seen() {}
    }
    export const run = (): string => {
      const c = new C(), found: string[] = [];
      for (const key in c) found.push(key);
      return [c.sum(1, 2), (c as any).columns, found].join();
    };`,
  "a class that its decorator replaces": `
    let made = 0;
    function counted<T extends new (...values: any[]) => object>(base: T): T {
      return class extends base { constructor(...values: any[]) { super(...values); made++; } };
    }
    @counted export class C<T> {
      static first = C.name;
      static self = (): unknown => C;
      constructor(public value?: T) {}
      again(): C<T> { return new C(this.value); }
    }
    class D extends C<number> { more(): number { return this.value! + 1; } }
    namespace N { @counted export class E {} export const same = (): boolean => E === N.E; }
    export default @counted class { n = 1; }
    export const run = (): string => {
      new C(1).again(); new N.E();
      return [made, C.first, C.self() === C, new D(4).more(), new D() instanceof C, N.same(), made].join();
    };`,
  "keys, pairs of accessors and decorators that are missing": `${LOG}
    const none: any = undefined;
    const typed = (target: any, key: any): void => { log.push(typeof key + String(key)); };
    const key = (name: string) => { log.push("key " + name); return name; };
    class C {
      @typed 1() {}
      @typed 0x10 = 2;
      @typed [3]() {}
      @typed static 1.5 = 1;
      @none @d("beside none") m() {}
      @d("declared") declare [key("later")]: number;
      @d("getter") get a(): number { return 1; }
      set a(@d("value") value: number) {}
      get b(): number { return 1; }
      @d("setter") set b(@d("its value") value: number) {}
      set c(@d("of no decorated setter") value: number) {}
      static get a(): number { return 1; }
      static set a(@d("of another accessor") value: number) {}
    }
    abstract class A { @d("abstract") abstract [key("missing")]: number; }
    export const run = (): string => log.join(";");`,
  "private names in a decorator": `${LOG}
    class C {
      static #tag = "private";
      @d(C.#tag) m() {}
      @d("static") static s = C.#tag.length
    }
    @d("class") class D { static #tag = "private"; @d(D.#tag) m() {} static n = D.name; }
    export const run = (): string => [...log, C.s, D.n].join(";");`,
  "types and enums in a decorator": `
    enum Size { Small = 3 }
    const log: unknown[] = [];
    const say = <T>(value: T) => (target: object, key: string | symbol): void => { log.push(value, String(key)); };
    class C { @say<number>(Size.Small as number) a!: string; @(say({ n: 1 } as const)) b = 1; }
    class Plain { c = 1 }
    export const run = (): string => JSON.stringify([log, Object.keys(new Plain())]);`,
  "what reflect-metadata adds": `
    const log: string[] = [];
    (Reflect as any).decorate = (decorators: Function[], target: any, key: string, property: unknown) => {
      log.push([decorators.length, typeof target, key, typeof property].join());
      return key === undefined ? target : property;
    };
    const d = (target: any, key?: string): void => {};
    @d class C { @d a = 1; @d m() {} }
    export const run = (): string => log.join(";");`,
};

function inNode(source: string): string {
  const { ES2022 } = ts.ScriptTarget;
  const compilerOptions = { experimentalDecorators: true, target: ES2022, module: ts.ModuleKind.CommonJS };
  const exports: { run?: () => string } = {};
  // A Reflect of its own: one program adds to it.
  new Function("exports", "Reflect", ts.transpileModule(source, { compilerOptions }).outputText)(
    exports,
    Object.create(Reflect),
  );
  return exports.run!();
}

describe("#10162 — experimentalDecorators", { timeout: 240_000 }, () => {
  it.each(Object.entries(PROGRAMS))("answers as node does: %s", async (_name, source) => {
    const result = await compileMulti({ "./main.ts": source }, "./main.ts", { experimentalDecorators: true });
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    expect((wrapCompiledExports(result, instance) as { run(): string }).run()).toBe(inNode(source));
  });

  it("takes decorators at accessors of one name that are no pair", async () => {
    const source = `const d: any = () => {};
      class C { @d get a() { return 1; } @d static set a(value: any) {} @d get [d]() { return 1; } @d set [d](v) {} }
      export const run = () => 1;`;
    const { errors } = await compileMulti({ "./main.ts": source }, "./main.ts", { experimentalDecorators: true });
    expect(errors.filter(({ severity }) => severity === "error")).toEqual([]);
  });

  it("converts to a fixed-width number type in the code of a decorator, as behind it", async () => {
    const source = `type i32 = number; const log: number[] = [];
      const o = (f: (a: number) => number) => (target: any, key: any): void => { log.push(f(2.7)); };
      class C { @o((a: number) => { const q: i32 = a; return q; }) m() {} }
      export const run = (): string => log.join();`;
    const result = await compileMulti({ "./main.ts": source }, "./main.ts", { experimentalDecorators: true });
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    expect((wrapCompiledExports(result, instance) as { run(): string }).run()).toBe("2");
  });

  it.each([
    ["an expression", `const X = class { @d m() {} };`, 1206],
    ["a private name", `class C { @d #x() {} }`, 1206],
    ["an overload", `class C { @d m(): void; @d m(a?: any) {} }`, 1249],
    ["a function", `@d function f() {}`, 1206],
    ["a parameter of a function", `function f(@d a: any) {}`, 1206],
    ["both accessors", `class C { @d get a() { return 1; } @d set a(value) {} }`, 1207],
  ])("refuses a decorator at %s, as TypeScript does", async (_place, text, code) => {
    const source = `const d: any = () => {}; ${text} export const run = () => 1;`;
    for (const skipSemanticDiagnostics of [false, true]) {
      const options = { experimentalDecorators: true, skipSemanticDiagnostics };
      const { success, errors } = await compileMulti({ "./main.ts": source }, "./main.ts", options);
      expect([success, errors.map((error) => error.code)]).toEqual([false, [code]]);
    }
  });

  it("leaves the decorators of a JavaScript file as they are", async () => {
    const source = `let kind; function d(value, context) { kind = context.kind; }
      class C { @d m() {} }
      export const run = () => kind;`;
    const result = await compileMulti({ "./main.js": source }, "./main.js", { experimentalDecorators: true });
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    expect((wrapCompiledExports(result, instance) as { run(): string }).run()).toBe("method");
  });
});
