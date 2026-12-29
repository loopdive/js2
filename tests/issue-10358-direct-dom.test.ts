// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it, expect } from "vitest";
import { JSDOM } from "jsdom";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";
import { compile } from "../src/index.js";
import { buildCompiledImports, instantiateWasm } from "../src/runtime.js";

for (const target of ["standalone", "linear"] as const) {
  const build = async (body: string, domBatching?: boolean, domCommandBuffer = false, parameters = "") => {
    await yieldToRpc();
    const r = await compile("export function run(" + parameters + "):number{" + body + "}", {
      target,
      fileName: "view.ts",
      platform: "web",
      ir: true,
      directDom: true,
      domBatching,
      domCommandBuffer,
    });
    expect(r.errors.filter((e) => e.severity === "error")).toEqual([]);
    expect(r.capabilityProviderDiagnostics ?? []).toEqual([]);
    return r;
  };
  it(
    target + " flushes each dynamic packet before the dependent read and resets it after a throw",
    async () => {
      const r = await build(
        `
      let total=0;
      for(let i=0;i<5;i++){
        const item=document.createElement("p");
        if(i&1)item.setAttribute("title","v"+i);
        item.textContent=i&1?"odd":"even";
        const attr=item.getAttribute("title");
        if(attr!==null && attr.length===2)total++;
      }
      return total;
    `,
        true,
        true,
      );
      const events: string[] = [];
      let fail = true;
      const doc = {
        nodeType: 9,
        createElement() {
          events.push("create");
          let title: string | null = null;
          return {
            setAttribute(k: string, v: string) {
              events.push(v);
              title = v;
            },
            set textContent(v: string) {
              events.push(v);
              if (v === "odd" && fail) throw new Error("stop here");
            },
            getAttribute() {
              events.push("read");
              return title;
            },
          };
        },
      } as unknown as Document;
      const host = buildCompiledImports(r, undefined, { pageAccess: "trusted", domRoot: doc });
      expect(Object.keys(host.env).sort()).toEqual(["Document_flush", "Element_getAttribute"]);
      const { instance } = await instantiateWasm(r.binary, host.env);
      host.setInstance(instance);
      const run = instance.exports.run as Function;
      expect(() => run()).toThrow("stop here");
      expect(events).toEqual(["create", "even", "read", "create", "v1", "odd"]);
      fail = false;
      events.length = 0;
      expect(run()).toBe(2);
      expect(events).toEqual([
        "create",
        "even",
        "read",
        "create",
        "v1",
        "odd",
        "read",
        "create",
        "even",
        "read",
        "create",
        "v3",
        "odd",
        "read",
        "create",
        "even",
        "read",
      ]);
    },
    120000,
  );
  it(
    target + " protects the outer bytecode during a synchronous reentrant write",
    async () => {
      const r = await build(
        `
      const item=document.createElement("section");
      if(flag)item.setAttribute("class","active");
      item.textContent=flag?"outer":"inner";
      return 1;`,
        true,
        true,
        "flag:number",
      );
      const events: string[] = [];
      const doc = {
        nodeType: 9,
        createElement() {
          events.push("create");
          return {
            setAttribute() {
              events.push("set");
              run(0);
              events.push("back");
            },
            set textContent(v: string) {
              events.push(v);
            },
          };
        },
      } as unknown as Document;
      const host = buildCompiledImports(r, undefined, { pageAccess: "trusted", domRoot: doc });
      expect(Object.keys(host.env)).toEqual(["Document_flush"]);
      const { instance } = await instantiateWasm(r.binary, host.env);
      host.setInstance(instance);
      const run = instance.exports.run as Function;
      expect(run(1)).toBe(1);
      expect(events).toEqual(["create", "set", "create", "inner", "back", "outer"]);
    },
    120000,
  );
  it.each([false, true])(
    target + " preserves a nonzero first index, Unicode, the partial tail and order, buffer=%s",
    async (buffered) => {
      const r = await build(
        `
      for(let i=7;i<42;i++){
        const item=document.createElement("article");
        item.setAttribute("id","item-"+i);
        if(i&1)item.setAttribute("class","odd");
        item.textContent="🦋 "+i;
      }
      return 35;`,
        true,
        buffered,
      );
      const { document } = new JSDOM().window;
      const create = document.createElement.bind(document);
      const nodes: Element[] = [];
      document.createElement = ((tag: string) => {
        const el = create(tag);
        nodes.push(el);
        return el;
      }) as Document["createElement"];
      const host = buildCompiledImports(r, undefined, { pageAccess: "trusted", domRoot: document });
      let flushes = 0;
      const flush = host.env.Document_flush;
      expect(!!flush).toBe(buffered);
      if (flush)
        host.env.Document_flush = (...args: unknown[]) => {
          flushes++;
          return flush(...args);
        };
      const { instance } = await instantiateWasm(r.binary, host.env);
      host.setInstance(instance);
      expect((instance.exports.run as Function)()).toBe(35);
      expect(flushes).toBe(buffered ? 3 : 0);
      expect(nodes.map((n) => [n.id, n.className, n.textContent])).toEqual(
        Array.from({ length: 35 }, (_, j) => {
          const i = j + 7;
          return ["item-" + i, i & 1 ? "odd" : "", "🦋 " + i];
        }),
      );
    },
    120000,
  );
  it(
    target + " completes the current element before early exit, even with buffering",
    async () => {
      const r = await build(
        `
      for(let i=0;i<18;i++){
        const item=document.createElement("span");
        item.textContent=i&1?"odd":"even";
        if(i===2)return 1;
      }
      return 0;`,
        true,
        true,
      );
      expect(r.imports.map((i) => i.name)).toContain("Document_flush");
      const events: string[] = [];
      const doc = {
        nodeType: 9,
        createElement() {
          return {
            set textContent(v: string) {
              events.push(v);
            },
          };
        },
      } as unknown as Document;
      const host = buildCompiledImports(r, undefined, { pageAccess: "trusted", domRoot: doc });
      const { instance } = await instantiateWasm(r.binary, host.env);
      host.setInstance(instance);
      expect((instance.exports.run as Function)()).toBe(1);
      expect(events).toEqual(["even", "odd", "even"]);
    },
    120000,
  );
  it(
    target + " binds the owning realm's methods and accessors without compound imports",
    async () => {
      const r = await build(
        `
      const parent=document.createElement("article");
      parent.setAttribute("class","🌻");
      parent.textContent="a";
      parent.textContent+="b";
      for(let j=0;j<3;j++){
        const child=document.createElement("i");
        parent.appendChild(child);
      }
      const attr=parent.getAttribute("class");
      if(attr!==null && attr.length===2)return 1;
      return 0;`,
        false,
      );
      const { document, Element, Node } = new JSDOM().window;
      const made: HTMLElement[] = [];
      const create = document.createElement.bind(document);
      document.createElement = ((name: string) => {
        const el = create(name);
        made.push(el);
        return el;
      }) as Document["createElement"];
      const host = buildCompiledImports(r, undefined, { pageAccess: "trusted", domRoot: document });
      expect(made).toHaveLength(0);
      expect(Object.keys(host.env).sort()).toEqual([
        "Document_createElement",
        "Element_getAttribute",
        "Element_get_textContent",
        "Element_setAttribute",
        "Node_appendChild",
        "Node_set_textContent",
      ]);
      const { instance } = await instantiateWasm(r.binary, host.env);
      const late = (): never => {
        throw Error("late lookup");
      };
      const text = Object.getOwnPropertyDescriptor(Node.prototype, "textContent")!;
      // A real method import must not go through a wrapper that fetches the
      // method from its receiver again at each call.
      document.createElement = late;
      Element.prototype.getAttribute = late;
      Element.prototype.setAttribute = late;
      Node.prototype.appendChild = late;
      Object.defineProperty(Node.prototype, "textContent", { get: late, set: late, configurable: true });
      expect((instance.exports.run as Function)()).toBe(1);
      expect(made.map((el) => el.tagName)).toEqual(["ARTICLE", "I", "I", "I"]);
      expect(text.get!.call(made[0])).toBe("ab");
      expect([...made[0]!.children]).toEqual(made.slice(1));
    },
    120000,
  );
  it.each([true, false])(
    target + " delivers synchronous custom element callbacks in order with domBatching=%s",
    async (domBatching) => {
      const r = await build(
        `
      for(let i=0;i<17;i++){
        const el=document.createElement("x-watch");
        el.setAttribute("first","a");
        el.setAttribute("second","b");
      }
      return 17;`,
        domBatching,
      );
      const win = new JSDOM().window;
      const events: string[] = [];
      class Watch extends win.HTMLElement {
        static observedAttributes = ["first", "second"];
        constructor() {
          super();
          events.push("create");
        }
        attributeChangedCallback(name: string) {
          events.push(name + " " + this.getAttribute("second"));
        }
      }
      win.customElements.define("x-watch", Watch);
      const host = buildCompiledImports(r, undefined, { pageAccess: "trusted", domRoot: win.document });
      expect(Object.keys(host.env).sort()).toEqual(
        domBatching ? ["Document_createAttributes2"] : ["Document_createElement", "Element_setAttribute"],
      );
      const { instance } = await instantiateWasm(r.binary, host.env);
      expect((instance.exports.run as Function)()).toBe(17);
      expect(events).toEqual(Array.from({ length: 17 }, () => ["create", "first null", "second b"]).flat());
    },
    120000,
  );
  it(
    target + " keeps an intervening dependent read between two writes",
    async () => {
      const r = await build(`
      const el=document.createElement("p");
      el.setAttribute("title","before");
      const prev=el.getAttribute("title");
      el.setAttribute("title","after");
      return prev==="before"?1:0;`);
      expect(r.imports.map((i) => i.name)).toContain("__page_exchange");
      const { document } = new JSDOM().window;
      const events: string[] = [];
      const create = document.createElement.bind(document);
      document.createElement = ((tag: string) => {
        const el = create(tag);
        const set = el.setAttribute.bind(el);
        const get = el.getAttribute.bind(el);
        el.setAttribute = (k, v) => {
          events.push(v);
          set(k, v);
        };
        el.getAttribute = (k) => {
          events.push("read");
          return get(k);
        };
        return el;
      }) as Document["createElement"];
      const host = buildCompiledImports(r, undefined, { pageAccess: "trusted", domRoot: document });
      const { instance } = await instantiateWasm(r.binary, host.env);
      host.setInstance(instance);
      expect((instance.exports.run as Function)()).toBe(1);
      expect(events).toEqual(["before", "read", "after"]);
    },
    120000,
  );
  it(
    target + " keeps document references local and reads nullable UTF-16 lengths",
    async () => {
      const r = await build(`
 const root=document.createElement("section");
 root.setAttribute("class","🦋");
 root.textContent="rea";
 root.textContent+="dy";
 for(let j=2;j<5;j++){
 const child=document.createElement("i");
 root.appendChild(child);
 }
 const value=root.getAttribute("class");
 if(value!==null && value.length===2)return 1;
 return 0;`);
      expect(r.imports.map((i) => i.name)).toEqual(
        expect.arrayContaining([
          "Document_appendNew",
          "Element_getAttribute",
          "Element_setAttribute",
          "Node_set_textContent",
          "Document_createElement",
        ]),
      );
      const module = new WebAssembly.Module(r.binary as BufferSource);
      expect(
        WebAssembly.Module.imports(module)
          .filter((i) => i.module === "wasm:js-string")
          .map((i) => i.name)
          .sort(),
      ).toEqual(["concat", "length"]);
      const { document } = new JSDOM().window;
      expect(() => buildCompiledImports(r, undefined, { domRoot: document })).toThrow(/trusted/);
      expect(() => buildCompiledImports(r, undefined, { pageAccess: "ocap", domRoot: document })).toThrow(/trusted/);
      expect(() => buildCompiledImports(r, undefined, { pageAccess: "trusted", domRoot: document.body })).toThrow(
        /whole document/,
      );
      expect(() =>
        buildCompiledImports(r, undefined, { pageAccess: "trusted", domRoot: document, onRequest() {} }),
      ).toThrow(/observer/);
      const original = document.createElement.bind(document);
      const made: Element[] = [];
      document.createElement = ((tag: string) => {
        const el = original(tag);
        made.push(el);
        return el;
      }) as Document["createElement"];
      const bindings = buildCompiledImports(r, undefined, { pageAccess: "trusted", domRoot: document });
      expect(Object.getPrototypeOf(bindings)).toBeNull();
      expect(Object.getPrototypeOf(bindings["wasm:js-string"]!)).toBeNull();
      for (const instance of [
        new WebAssembly.Instance(module, bindings),
        (await instantiateWasm(r.binary, bindings.env)).instance,
      ]) {
        bindings.setInstance(instance);
        made.length = 0;
        expect((instance.exports.run as Function)()).toBe(1);
        expect(made.map((node) => node.tagName)).toEqual(["SECTION", "I", "I", "I"]);
        expect(made[0]!.textContent).toBe("ready");
        expect(made[0]!.getAttribute("class")).toBe("🦋");
        expect([...made[0]!.children]).toEqual(made.slice(1));
      }
      const missing = await build(
        'const node=document.createElement("p");const attr=node.getAttribute("id");if(attr!==null&&attr.length===0)return 1;return 0;',
      );
      const host = buildCompiledImports(missing, undefined, { pageAccess: "trusted", domRoot: document });
      const { instance } = await instantiateWasm(missing.binary, host.env);
      expect((instance.exports.run as Function)()).toBe(0);
    },
    120000,
  );
  it(
    target + " batches only complete write loops, including the tail, and stops at the first throw",
    async () => {
      const r = await build(`
      for(let i=3;i<38;i++){
        const item=document.createElement("article");
        item.setAttribute("class","a");
        item.setAttribute("class","b");
      }
      return 9;`);
      const effects: string[] = [];
      let failAt = 0,
        made = 0;
      const domRoot = {
        nodeType: 9,
        createElement(tag: string) {
          const id = ++made;
          effects.push(tag);
          return {
            setAttribute(key: string, value: string) {
              effects.push(id + key + value);
              if (id === failAt) throw Error("stop");
            },
          };
        },
      } as unknown as Document;
      const host = buildCompiledImports(r, undefined, { pageAccess: "trusted", domRoot });
      expect(Object.keys(host.env)).toEqual(["Document_createAttributes2"]);
      const create = host.env.Document_createAttributes2!;
      const sizes: number[] = [];
      host.env.Document_createAttributes2 = (...args: unknown[]) => {
        sizes.push(args.at(-1) as number);
        return create(...args);
      };
      const { instance } = await instantiateWasm(r.binary, host.env);
      const run = instance.exports.run as Function;
      expect(run()).toBe(9);
      expect(sizes).toEqual([16, 16, 3]);
      expect(effects).toEqual(
        Array.from({ length: 35 }, (_, i) => ["article", i + 1 + "classa", i + 1 + "classb"]).flat(),
      );
      made = 0;
      failAt = 18;
      expect(() => run()).toThrow("stop");
      expect(made).toBe(18);
      expect(effects.at(-1)).toBe("18classa");
    },
    120000,
  );
  it(
    target + " retains intervening work and observes each actual attribute read",
    async () => {
      const r = await build(`
      let count=0;
      for(let i=0;i<4;i++){
        const item=document.createElement("p");
        item.setAttribute("title","other");
        const attr=item.getAttribute("title");
        if(attr!==null && attr.length===2)count=count+i;
      }
      return count;`);
      let reads = 0;
      const domRoot = {
        nodeType: 9,
        createElement() {
          let set = false;
          return {
            setAttribute() {
              set = true;
            },
            getAttribute() {
              if (!set) throw Error("read before write");
              return [null, "🦋", "", "ab"][reads++];
            },
          };
        },
      } as unknown as Document;
      const host = buildCompiledImports(r, undefined, { pageAccess: "trusted", domRoot });
      expect(Object.keys(host.env)).toEqual(["Document_createAttributes1_getAttribute"]);
      const { instance } = await instantiateWasm(r.binary, host.env);
      expect((instance.exports.run as Function)()).toBe(4);
      expect(reads).toBe(4);
    },
    120000,
  );
  it(
    target + " preserves early exit and unbatched text effects",
    async () => {
      const r = await build(`
      for(let i=0;i<32;i++){
        const node=document.createElement("em");
        node.textContent="done";
        if(i===2)return i;
      }
      return -1;`);
      const writes: string[] = [];
      const domRoot = {
        nodeType: 9,
        createElement() {
          return {
            set textContent(v: string) {
              writes.push(v);
            },
          };
        },
      } as unknown as Document;
      const host = buildCompiledImports(r, undefined, { pageAccess: "trusted", domRoot });
      const { instance } = await instantiateWasm(r.binary, host.env);
      expect((instance.exports.run as Function)()).toBe(2);
      expect(writes).toEqual(["done", "done", "done"]);
    },
    120000,
  );
  it(
    target + " keeps escaped elements on the ordinary page",
    async () => {
      const r = await build('const el=document.createElement("div"); document.body.appendChild(el); return 42;');
      expect(r.imports.map((i) => i.name)).toContain("__page_exchange");
      const { document } = new JSDOM().window;
      const host = buildCompiledImports(r, undefined, { pageAccess: "trusted", domRoot: document.body });
      const { instance } = await instantiateWasm(r.binary, host.env);
      host.setInstance(instance);
      expect((instance.exports.run as Function)()).toBe(42);
      expect(document.body.children).toHaveLength(1);
    },
    120000,
  );
}
