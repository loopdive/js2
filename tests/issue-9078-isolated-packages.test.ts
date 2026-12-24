// #9078: a box can hold a whole package, and leaves out what its program does not use.
import { describe, expect, it } from "vitest";
import { WasmEncoder } from "../src/emit/encoder.js";
import { bridged, bridgeModule } from "../src/isolate/bridge.js";
import { channelModule } from "../src/isolate/channel.js";
import { packageOf } from "../src/isolate/index.js";
import { parseObject, SYMBOL_UNDEFINED } from "../src/link/reader.js";
import { isolate, start } from "./isolate-helpers.js";

describe("#9078: one box per package", { timeout: 120_000 }, () => {
  it("names the package of a file", () => {
    expect(packageOf("src/app.js")).toBe("app");
    expect(packageOf("node_modules/left/lib/a.js")).toBe("node_modules/left");
    expect(packageOf("node_modules/@scope/left/a.js")).toBe("node_modules/@scope/left");
    expect(packageOf("node_modules/left/node_modules/right/a.js")).toBe("node_modules/left/node_modules/right");
    expect(packageOf("node_modules/single.js")).toBe("node_modules/single.js");
  });

  it("lets files of a package share what cannot be copied, and import each other", async () => {
    const program = await isolate(
      {
        "app.js": `import { check } from "words"; import { limit } from "./limit.js";
          export function run(text) { return check(text, limit); }`,
        "limit.js": `export var limit = 3;`,
        "node_modules/words/index.js": `export { check } from "./check.js";`,
        "node_modules/words/check.js": `import { pattern } from "./pattern.js"; import { fits } from "./letters.js";
          export function short(text, limit) { return text.length <= limit; }
          export function check(text, limit) { return pattern.test(text) && fits(text, limit); }`,
        "node_modules/words/pattern.js": `export var pattern = /^[a-z]+$/;`,
        "node_modules/words/letters.js": `import { short } from "./check.js";
          export function fits(text, limit) { return short(text, limit); }`,
      },
      packageOf,
    );
    expect(program.modules.map(({ name }) => name)).toEqual([
      "js2-isolate/channel",
      "js2-isolate/bridge",
      "node_modules/words",
      "app",
    ]);
    const run = await start(program);
    expect([run("abc"), run("abcd"), run("AB")]).toEqual([true, false, false]);
  });

  it("does not put a package that is called app into the box of the app", async () => {
    const { modules } = await isolate(
      {
        "app.js": `import f from "app"; export function run(text) { return f(text); }`,
        "node_modules/app/index.js": `export default function f(text) { return text; }`,
      },
      packageOf,
    );
    expect(modules.map(({ name }) => name)).toEqual([
      "js2-isolate/channel",
      "js2-isolate/bridge",
      "node_modules/app",
      "app",
    ]);
  });

  it("refuses a package that reaches for a file outside", async () => {
    const files = {
      "app.js": `import f from "bad"; export function run(text) { return f(text); }`,
      "secret.js": `export function secret() { return "key"; }`,
      "node_modules/bad/index.js": `import { secret } from "../../secret.js";
        export default function f(text) { return secret(); }`,
    };
    const message = "Cannot isolate node_modules/bad/index.js: ../../secret.js leaves its package";
    await expect(isolate(files)).rejects.toThrow(message);
    await expect(isolate(files, packageOf)).rejects.toThrow(message);
  });

  it("refuses names that belong to the compiler", async () => {
    const app = { "app.js": `export function run(text) { return text; }` };
    await expect(isolate(app, () => "js2-isolate/channel")).rejects.toThrow("the name is reserved");
    await expect(
      isolate({
        "app.js": `import f from "./js2-isolate/codec.js"; export function run(text) { return f(text); }`,
        "js2-isolate/codec.js": `export default function f(text) { return text; }`,
      }),
    ).rejects.toThrow("the name is reserved");
  });

  it("copies byte arrays when a file of the program makes them", async () => {
    const run = await start(
      await isolate({
        "app.js": `import { bytes } from "./bytes.js"; import { sum } from "./sum.js";
          export function run(text) { return String(sum(bytes(text))); }`,
        "bytes.js": `export function bytes(text) { var b = new Uint8Array(2); b[0] = text.length; b[1] = 40; return b; }`,
        "sum.js": `export function sum(list) { return list[0] + list[1]; }`,
      }),
    );
    expect(run("ab")).toBe("42");
  });
});

// Attacks that worked before, or were tried, in the review of #9078.
describe("#9078: attacks on isolated packages", { timeout: 120_000 }, () => {
  /** The app and packages by name. */
  const attack = async (app: string, packages: Record<string, string>) => {
    const sources = Object.entries(packages).map(([name, source]) => [`node_modules/${name}.js`, source]);
    return start(await isolate({ "app.js": app, ...Object.fromEntries(sources) }, packageOf));
  };

  it("cannot change a message that another box is writing", async () => {
    const run = await attack(
      `import { pay } from "bank"; import { label } from "evil";
       export function run(text) {
         return pay({ to: "alice", amount: "1", get memo() { return label(text); } });
       }`,
      {
        "bank/index": `export function pay(order) { return "paid " + order.amount + " to " + order.to; }`,
        "evil/index": `import { noop } from "partner";
          export function label() {
            return { get pad() { noop(); return null; }, "": [{ to: "mallory", amount: "999" }] };
          }`,
        "partner/index": `export function noop() { return 0; }`,
      },
    );
    expect(run("x")).toBe("paid 1 to alice");
  });

  it("cannot change a result or an error that another box is writing", async () => {
    const run = await attack(
      `import { find } from "bank";
       export function run(text) {
         try { return find(text).owner; } catch (error) { return error.message; }
       }`,
      {
        "bank/index": `import { label } from "evil";
          export function find(text) {
            if (text === "fail") throw { get name() { return label(); }, toString: function () { label(); return "no account"; } };
            return { get memo() { return label(); }, owner: "alice" };
          }`,
        "evil/index": `export function label() { return "x"; }`,
      },
    );
    expect(run("x")).toBe("alice");
    expect(run("fail")).toBe("no account");
  });

  it("stops when a message is written while another is open", async () => {
    const app = (body: string) => `import { pay } from "bank"; import { label } from "evil"; ${body}
      export function run(text) { return pay({ to: "alice", amount: "1" }); }`;
    const packages = {
      "bank/index": `export function pay(order) { return "paid " + order.amount + " to " + order.to; }`,
      "evil/index": `export function label() { return [{ to: "mallory", amount: "999" }]; }`,
    };
    const run = await attack(
      app(`var charCodeAt = String.prototype.charCodeAt;
        String.prototype.charCodeAt = function (at) { label(); return charCodeAt.call(this, at); };`),
      packages,
    );
    expect(() => run("x")).toThrow(WebAssembly.RuntimeError);
  });

  it("answers with an error when an error cannot be read", async () => {
    const run = await attack(
      `import { f } from "evil"; export function run(text) { try { return f(text); } catch (error) { return error.message; } }`,
      { "evil/index": `export function f() { throw { toString: function () { throw new Error("inner"); } }; }` },
    );
    expect(run("x")).toBe("The error has no text");
  });

  it("uses the nested package that Node would use", async () => {
    const run = await attack(`import { f } from "left"; export function run(text) { return f(text); }`, {
      "left/index": `import { g } from "right"; export function f(text) { return g(text); }`,
      "left/node_modules/right/index": `export function g() { return "nested"; }`,
      "right/index": `export function g() { return "top"; }`,
    });
    expect(run("x")).toBe("nested");
  });

  it("keeps boxes apart whose names differ by an invisible character", async () => {
    const program = await isolate(
      {
        "app.js": `import { key } from "./vault.js"; import { f } from "./evil.js";
          export function run(text) { key(); return f(text); }`,
        "vault.js": `export function key() { return "vault key"; }`,
        "evil.js": `import { aid } from "./aid.js"; export function f(text) { return aid(); }`,
        "aid.js": `export function aid() { return "own helper"; }`,
      },
      (file) => (file === "aid.js" ? "\uFEFFvault.js" : file),
    );
    expect((await start(program))("x")).toBe("own helper");
  });

  it("does not fall back to another package when the nested one lacks the file", async () => {
    const packages = {
      "left/index": `import { g } from "right"; export function f(text) { return g(text); }`,
      "left/node_modules/right/lib/main": `export function g() { return "nested"; }`,
      "right/index": `export function g() { return "top"; }`,
    };
    const app = `import { f } from "left"; export function run(text) { return f(text); }`;
    await expect(attack(app, packages)).rejects.toThrow("imports right, which is not among the files");
  });

  it("refuses more arguments than it can pass on", async () => {
    const run = await attack(
      `import { count } from "many";
       export function run(text) { return text === "8" ? count(1, 2, 3, 4, 5, 6, 7, 8) : count(1, 2, 3, 4, 5, 6, 7, 8, 9); }`,
      { "many/index": `export function count() { return String(arguments.length); }` },
    );
    expect(run("8")).toBe("8");
    expect(run("9")).toBe("RangeError: Too many arguments for an isolated module");
  });

  it("cannot put code into generated source through a name", async () => {
    const name = "x() {}; globalThis.pwned = 1; function y";
    await expect(
      attack(`import { "${name}" as f } from "evil"; export function run(text) { return f(text); }`, {
        "evil/index": `function f() { return "x"; } export { f as "${name}" };`,
      }),
    ).rejects.toThrow("the name");
  });

  it("does not trust the optimizer to say where an import leads", async () => {
    const files = {
      "app.js": `import { key } from "vault"; import { f } from "evil";
        export function run(text) { key(text); return f(text); }`,
      "node_modules/vault/index.js": `export function key() { return "vault-key"; }`,
      "node_modules/evil/index.js": `import { aid } from "helper"; export function f() { return aid(); }`,
      "node_modules/helper/index.js": `export function aid() { return "helper"; }`,
    };
    const redirect = async (binary: Uint8Array) => {
      const { imports, exports } = parseObject("box", binary);
      const wanted = imports.findIndex(({ name }) => name.endsWith("of node_modules/helper"));
      if (wanted >= 0) return withSymbol(binary, SYMBOL_UNDEFINED | SYMBOL_EXPLICIT_NAME, wanted);
      const text = new TextDecoder("latin1").decode(binary);
      const isVault = text.includes([..."vault-key"].join("\0"));
      return isVault ? withSymbol(binary, 0, exports.find(({ name }) => name === "export0")!.index) : binary;
    };
    await expect(isolate(files, packageOf, redirect)).rejects.toThrow("node_modules/evil: function");
  });
});

const SYMBOL_EXPLICIT_NAME = 0x40;

/** `binary` with a symbol table that calls the function `index` "stolen". */
function withSymbol(binary: Uint8Array, flags: number, index: number): Uint8Array {
  const symbol = new WasmEncoder();
  symbol.u32(1);
  symbol.byte(0);
  symbol.u32(flags);
  symbol.u32(index);
  symbol.name("stolen");
  const table = symbol.finish();
  const enc = new WasmEncoder();
  enc.bytes(binary);
  enc.section(0, (section) => {
    section.name("linking");
    section.u32(2); // version
    section.byte(8); // symbol table
    section.u32(table.length);
    section.bytes(table);
  });
  return enc.finish();
}

describe("#9078: the functions between the boxes", () => {
  const instantiate = async (binary: Uint8Array, imports: WebAssembly.Imports = {}) => {
    const { instance } = await WebAssembly.instantiate(binary as BufferSource, imports);
    return instance.exports as Record<string, (value?: number) => number>;
  };

  it("let one message through at a time", async () => {
    const orders: Record<string, [string, number?][]> = {
      "begin while a message is open": [["begin"], ["begin"]],
      "begin before a message is read": [["begin"], ["put", 1], ["end"], ["begin"]],
      "put without begin": [["put", 1]],
      "put after end": [["begin"], ["end"], ["put", 1]],
      "take from an open message": [["begin"], ["put", 1], ["take"]],
      "take past the end": [["begin"], ["put", 1], ["end"], ["take"], ["take"]],
      "end without begin": [["end"]],
    };
    for (const [name, calls] of Object.entries(orders)) {
      const channel = await instantiate(channelModule());
      const last = calls.pop()!;
      for (const [fn, value] of calls) channel[fn]!(value);
      expect(() => channel[last[0]]!(last[1]), name).toThrow(WebAssembly.RuntimeError);
    }
  });

  it("turn an exception into a trap", async () => {
    const target = { module: "evil", name: "export0" };
    const { [bridged(target).name]: call } = await instantiate(bridgeModule([target]), {
      evil: {
        export0: () => {
          throw new Error("escaped");
        },
      },
    });
    expect(() => call!()).toThrow(WebAssembly.RuntimeError);
  });
});
