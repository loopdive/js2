// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9287) `process` and `node:fs` of a WASI command on the IR path. Every program answers as node does, but for the first
// argument and the platform. Texts are printed as texts: a value of no known kind brings the whole console library.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type CompileOptions, compile } from "../src/index.js";
import { runWasiCommand } from "./helpers/wasi-command.js";

// Most programs take 5 to 15 s to compile.
vi.setConfig({ testTimeout: 120_000 });

const folder = mkdtempSync(join(tmpdir(), "js2-9287-"));
beforeAll(() => {
  vi.stubEnv("JS2WASM_DEFAULT_PATH", undefined);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

const INPUT = "first line\nzweite Zeile: é€😀\n";
const run = (source: string, stdin: string | Uint8Array = "", options: CompileOptions = {}) =>
  runWasiCommand(source, {
    compile: options,
    stdin,
    args: ["program.wasm", "one", "two é"],
    env: { HOME: "/home/me", EMPTY: "" },
    preopens: { "/data": folder, ".": folder },
  });

describe("#9287 process under WASI", () => {
  it("has the arguments, the environment, the streams and the status", async () => {
    const source = `
      const { argv }: { argv: string[] } = process; const env: NodeJS.ProcessEnv = process.env;
      process.stdout.write(argv.slice(1).join("|") + " " + env.HOME + " " + (env.EMPTY === "") + " " + (env.NONE ?? "none"));
      process.stdout.write(new Uint8Array([32, 65, 10]));
      process.stderr.write("err " + process.platform + process.cwd() + "\\n", () => { process.stdout.write("done\\n"); });
      process.exitCode = 3;`;
    expect(await run(source)).toEqual({
      out: "program.wasm|one|two é /home/me true none A\ndone\n",
      err: "err wasi/\n",
      status: 3,
    });
  });

  it("ends at process.exit, whatever still waits", async () => {
    const source = `import { exit } from "node:process";
      setTimeout(() => console.log("bad"), 1);
      try { console.log("a"); exit(260); } finally { console.log("bad"); }`;
    expect(await run(source)).toEqual({ out: "a\n", err: "", status: 4 });
  });

  it("ends with status 1 after an error, whatever exitCode says", async () => {
    const { err, status } = await run(`process.exitCode = 7; throw new Error("boom");`);
    expect({ err, status }).toEqual({ err: "Error: boom\n", status: 1 });
  });

  it("reads the input as a stream of texts, and timers have their turn", async () => {
    const source = `let text = ""; process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk) => { text += chunk; });
      process.stdin.on("end", () => { process.stdout.write(text.toUpperCase()); setTimeout(() => console.log("later"), 1); });`;
    expect((await run(source, INPUT)).out).toBe(`${INPUT.toUpperCase()}later\n`);
  });

  it("reads the input with for await, more than one chunk of it", async () => {
    const source = `let size = 0, sum = 0;
      for await (const chunk of process.stdin) { size += chunk.length; sum += chunk[chunk.length - 1]; }
      console.log(String(size), String(sum)); export {};`;
    const bytes = Uint8Array.from({ length: 100_000 }, (_, index) => index % 251);
    const { out } = await run(source, bytes);
    // The chunks hold 0x8000 bytes, and the last one the rest.
    expect(out).toBe(`100000 ${[0x7fff, 0xffff, 0x17fff, 99_999].reduce((all, at) => all + bytes[at]!, 0)}\n`);
  });

  it("has the members beside an assignment in JavaScript, which the checker takes for the declaration", async () => {
    const source = `const [, , file] = process.argv; process.exitCode = 3; process.stdout.write(file + "\\n");`;
    const { out, status } = await runWasiCommand(source, { args: ["program", "one"], compile: { fileName: "x.js" } });
    expect({ out, status }).toEqual({ out: "one\n", status: 3 });
  });

  it("leaves a `process` of the program alone", async () => {
    const source = `const process = { argv: ["own"] }; console.log(process.argv[0]!);
      const o = { process: 1 }; console.log(String(o.process));`;
    expect((await run(source)).out).toBe("own\n1\n");
  });
});

describe("#9287 node:fs under WASI", () => {
  it("reads a descriptor until its end", async () => {
    const source = `import { readSync } from "node:fs";
      const chunk = new Uint8Array(7); let text = "", n = 0;
      while ((n = readSync(0, chunk, 0, chunk.length, null)) > 0) { for (let i = 0; i < n; i++) text += String.fromCharCode(chunk[i]!); text += "/"; }
      process.stdout.write(text);`;
    expect((await run(source, "abcdefghij")).out).toBe("abcdefg/hij/");
  });

  it("writes, appends and reads files below the granted directories", async () => {
    writeFileSync(join(folder, "given.txt"), INPUT);
    const source = `import fs, { readFileSync as read } from "node:fs";
      console.log(String(read("/data/x/../given.txt", "utf8") === read("given.txt").toString()));
      fs.writeFileSync("out.txt", "héllo"); fs.appendFileSync("./out.txt", " more");
      const file = fs.openSync("/data/out.txt", "a"); fs.writeSync(file, "!"); fs.closeSync(file);
      process.stdout.write(read("out.txt", { encoding: "utf8" }) + " " + read("out.txt").length + " " + fs.existsSync("nope") + "\\n");`;
    expect((await run(source)).out).toBe("true\nhéllo more! 12 false\n");
    expect(readFileSync(join(folder, "out.txt"), "utf8")).toBe("héllo more!");
  });

  it("throws node's errors", async () => {
    const source = `import * as fs from "node:fs";
      const failure = (f: () => void): string => { try { f(); return "none"; } catch (e) { return (e as any).code + " " + (e as Error).message; } };
      console.log(failure(() => fs.readFileSync("nope")));
      console.log(failure(() => fs.readFileSync("/etc/passwd")));
      console.log(failure(() => fs.closeSync(99)));
      console.log(failure(() => fs.writeFileSync("", "x")));
      fs.closeSync(fs.openSync("new.txt", "wx+"));
      console.log(failure(() => fs.openSync("new.txt", "xw")));
      console.log(failure(() => fs.readFileSync(".")));
      console.log(failure(() => fs.writeFileSync("new.txt", 5 as any)));
      console.log(String(fs.existsSync("new.txt")), String(fs.existsSync("new.txt/")));`;
    expect((await run(source)).out).toBe(
      `ENOENT ENOENT: no such file or directory, open 'nope'
ENOENT ENOENT: no such file or directory, open '/etc/passwd'
EBADF EBADF: bad file descriptor, close
ENOENT ENOENT: no such file or directory, open ''
EEXIST EEXIST: file already exists, open 'new.txt'
EISDIR EISDIR: illegal operation on a directory, read
ERR_INVALID_ARG_TYPE The "data" argument must be of type string or an instance of Buffer, TypedArray, or DataView.
true false
`,
    );
  });

  it("reads the whole input at once", async () => {
    const source = `import { readFileSync } from "node:fs"; process.stdout.write(readFileSync(0, "utf8"));`;
    expect((await run(source, INPUT)).out).toBe(INPUT);
  });
});

describe("#9287 the library on linear memory", () => {
  it("shares no memory with the program's objects", async () => {
    const source = `import { readFileSync, writeFileSync } from "node:fs";
      writeFileSync("/data/linear.txt", "é".repeat(20_000));
      const texts: string[] = [];
      for (let index = 0; index < 500; index++) texts.push("text " + index);
      const { length } = readFileSync("/data/linear.txt", "utf8");
      process.stdout.write(length + " " + texts.join("").length + " " + texts[0] + " " + process.env.HOME);`;
    const { out } = await run(source, "", { target: "linear", environment: "wasi" });
    expect(out).toBe("20000 3890 text 0 /home/me");
  });
});

async function lacks(source: string, target?: "wasi"): Promise<string[]> {
  const { errors } = await compile(source, { target });
  return errors.map(({ message }) => /^The IR path does not support (.*?) yet\./.exec(message)?.[1] ?? message);
}

describe("#9287 what a command does not have", () => {
  it.each([
    ["a member of process", "process.kill(1);", "'process.kill'"],
    ["a function of node:fs", `import { statSync } from "node:fs"; statSync("x");`, "'statSync' of 'node:fs'"],
    ["another module", `import { join } from "node:path"; join("a");`, `the module "node:path"`],
  ])("refuses the program and names it: %s", async (_name, source, lack) => {
    expect(await lacks(source, "wasi")).toEqual([lack]);
  });

  it("is nothing of what it uses here", async () => {
    const source = `import { existsSync } from "node:fs"; process.exitCode = existsSync("x") ? 1 : 0;`;
    expect(await lacks(source, "wasi")).toEqual([]);
    expect(await lacks(source)).toEqual([`the module "node:fs"`, "'process'"]);
  });
});
