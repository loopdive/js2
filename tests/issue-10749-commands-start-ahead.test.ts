// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10749: with `evaluateStart`, a command for linear memory runs the modules before the first that asks its host. */
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { providedModule } from "../src/ir-option/system-program.js";
import { joinNodeModules } from "../src/node-library/module-files.js";
import { nonZeroSegments } from "../src/wasm/physical/image-inputs.js";
import { runWasiModule } from "./helpers/wasi-command.js";

const LIBRARY = `export const table = new Map();
for (let i = 0; i < 2000; i++) table.set("k" + i, { i, text: "v" + i * 3 });
export const state = { calls: 0 };`;

async function command(files: Record<string, string>, evaluateStart = true) {
  const options = { target: "linear", environment: "wasi", ir: true, emitWat: false, evaluateStart } as const;
  const { binary, errors, startedWhileCompiling } = await compileMulti(files, "./main.js", options);
  expect(errors.filter(({ severity }) => severity === "error")).toEqual([]);
  return { binary, errors, startedWhileCompiling };
}

/** What the command does, which is the same as when nothing of it ran before. */
async function runBoth(files: Record<string, string>, args: string[] = []) {
  const ahead = await command(files);
  expect(ahead.startedWhileCompiling).toBe(true);
  expect(ahead.errors).toEqual([]);
  const result = await runWasiModule(ahead.binary, { args: ["command", ...args] });
  const { binary } = await command(files, false);
  expect(result).toEqual(await runWasiModule(binary, { args: ["command", ...args] }));
  return result;
}

describe("#10749 commands that start ahead", () => {
  it("keeps what the first modules prepared", async () => {
    const result = await runBoth(
      {
        "./library.js": LIBRARY,
        "./main.js": `import { table } from "./library.js";
          console.log(table.size, table.get(process.argv[2]).text);
          Promise.resolve().then(() => console.log("later"));`,
      },
      ["k7"],
    );
    expect(result).toEqual({ out: "2000 v21\nlater\n", err: "", status: 0 });
  });

  it("runs a module once that stops midway while compiling", async () => {
    const result = await runBoth({
      "./library.js": LIBRARY,
      "./clock.js": `import { state } from "./library.js";
        state.calls++; export const now = Date.now(); state.calls++;`,
      "./main.js": `import { state } from "./library.js"; import { now } from "./clock.js";
        console.log(state.calls, now > 1.7e12);`,
    });
    expect(result.out).toBe("2 true\n");
  });

  it("prints in order, and ends as the program does", async () => {
    const files = {
      "./library.js": `${LIBRARY} console.log("library");`,
      "./main.js": `import { table } from "./library.js"; console.log("main", process.argv.length);
        if (table.size) throw new TypeError("no");`,
    };
    const { out, err, status } = await runBoth(files);
    expect([out, status]).toEqual(["library\nmain 2\n", 1]);
    expect(err).toContain("TypeError: no");
  });

  it("asks for the time origin only when it is read", async () => {
    const files = {
      "./library.js": `${LIBRARY} export const origin = () => performance.timeOrigin;`,
      "./main.js": `import { origin } from "./library.js";
        console.log(origin() > 1.7e12, origin() === origin());`,
    };
    expect((await runBoth(files)).out).toBe("true true\n");
    // A text that the library's module makes.
    expect(Buffer.from((await command(files)).binary).includes(Buffer.from("v5997", "utf16le"))).toBe(true);
  });

  it("has Node's library, which asks for the arguments, only in front of modules that can wait", () => {
    const files = {
      "./main.js": 'import "./names.js"; import "./waits.js"; import "./global.js"; console.log(process.title);',
      "./names.js": 'export const text = "setTimeout"; export const wait = ({ setTimeout: later }) => later();',
      "./waits.js": "export const wait = (then) => setTimeout(then, 1);",
      "./global.js": "export const { setInterval: every } = globalThis;",
    };
    const joined = joinNodeModules({ files }, { provided: providedModule }).files;
    const added = Object.keys(files).map((name) => joined[name] !== files[name as keyof typeof files]);
    expect(added).toEqual([true, false, true, true]);
  });

  it("begins with a memory of any size in as many pieces as engines take", () => {
    const image = new Uint8Array(60_000 * 100);
    for (let at = 0; at < image.length; at += 100) image[at] = 1;
    const segments = nonZeroSegments(image, 0);
    expect(segments.length).toBeLessThanOrEqual(50_000);
    const memory = new Uint8Array(image.length);
    for (const { offset, bytes } of segments) memory.set(bytes, offset);
    expect(Buffer.compare(memory, image)).toBe(0);
    expect(nonZeroSegments(image.subarray(0, 1000), 0)).toHaveLength(10);
  });

  it("gives the program the same passes", async () => {
    // Objects with so many names from constructors chosen at run time are wide records.
    const names = Array.from({ length: 140 }, (_, i) => `k${i}`);
    const files = {
      "./library.js": `${LIBRARY}
        function A(kind) { this.kind = kind; ${names.map((name) => `this.${name} = kind;`).join(" ")} }
        function B(kind) { this.kind = kind + 1; }
        const kinds = [() => A, () => B];
        export const create = (kind) => new (kinds[kind % 2]())(kind);`,
      "./main.js": `import { create } from "./library.js"; console.log(create(+process.argv[2]).kind, create(4).k139);`,
    };
    const { binary, startedWhileCompiling } = await command(files);
    expect(startedWhileCompiling).toBe(true);
    expect(Buffer.from(binary).includes("__create_wide_record")).toBe(true);
    expect((await runWasiModule(binary, { args: ["command", "7"] })).out).toBe("8 4\n");
  });

  it("leaves random numbers to the host", async () => {
    const files = {
      "./library.js": LIBRARY,
      "./random.js": "export const first = Math.random();",
      "./main.js": `import "./library.js"; import { first } from "./random.js"; console.log(first);`,
    };
    const { binary } = await command(files);
    const outputs = [await runWasiModule(binary), await runWasiModule(binary)].map(({ out }) => out);
    expect(outputs[0]).not.toBe(outputs[1]);
  });
});
