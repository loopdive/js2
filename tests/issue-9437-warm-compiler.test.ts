// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9437) `js2 --keep-warm`: programs compiled by a process in the background run as if this one had compiled them.
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { deserialize, serialize } from "node:v8";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type Build, type RunRequest, runProgram } from "../src/run/run-program.js";
import { buildOnWarmCompiler } from "../src/run/warm-compiler.js";

const IDLE_MS = 10_000;
const SERVE = ["--import", "tsx", join(import.meta.dirname, "helpers", "serve-builds.mts"), String(IDLE_MS)];

// The sockets are in the folder for temporary files, so this run sees only its own.
const directory = mkdtempSync(join(tmpdir(), "js2-warm-"));
beforeAll(() => void vi.stubEnv("TMPDIR", directory));
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

/** The free processes in the background. */
const compilers = (): number[] =>
  readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".idle"))
    .map((path) => Number.parseInt(basename(path), 10));

let programs = 0;
async function run(text: string, build: Parameters<typeof runProgram>[2]) {
  const file = join(directory, `${programs++}.js`);
  writeFileSync(file, text);
  const request: RunRequest = { file, module: false, libraries: [], prefer: "quick-build" };
  let out = "";
  let err = "";
  const code = await runProgram(request, { out: (part) => (out += part), err: (part) => (err += part) }, { build });
  return { out, err: err.replaceAll(basename(file), "FILE"), code };
}
const warm = (text: string) => run(text, (request) => buildOnWarmCompiler(request, SERVE));
const alive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

describe("#9437 a compiler in the background", { timeout: 120_000 }, () => {
  it("gives what a compile in this process gives, and stays for the next program", async () => {
    const texts = [
      `Array.prototype.map = 1; console.log("a"); Promise.resolve().then(() => console.log("b"));`,
      `console.log(typeof Array.prototype.map);`,
      `console.log("before"); throw new TypeError("x");`,
      `let a = 1; let a = 2;`,
    ];
    expect(await warm(texts[0]!)).toEqual({ out: "a\nb\n", err: "", code: 0 });
    const [first] = compilers();
    for (const text of texts) expect(await warm(text)).toEqual(await run(text, undefined));
    expect(compilers()).toEqual([first]);
  });

  it("has one compiler for each call at the same time, and none after the idle time", async () => {
    const results = await Promise.all([1, 2].map((n) => warm(`console.log("" + ${n});`)));
    expect(results.map(({ out }) => out)).toEqual(["1\n", "2\n"]);
    const started = compilers();
    expect(started).toHaveLength(2);
    await expect.poll(() => started.filter(alive), { timeout: 3 * IDLE_MS }).toEqual([]);
    expect(compilers()).toEqual([]);
  });

  it("starts another one when the free one was killed", async () => {
    await warm(`console.log("a");`);
    const [killed] = compilers();
    process.kill(killed!, "SIGKILL");
    await expect.poll(() => alive(killed!)).toBe(false);
    expect(await warm(`console.log("b");`)).toEqual({ out: "b\n", err: "", code: 0 });
    expect(compilers()).not.toContain(killed);
  });

  it("(#9815) sends every answer to its end before it stops for its memory", async () => {
    const folder = mkdtempSync(join(directory, "full-"));
    const file = join(folder, "large.js");
    // Its answer is larger than what a socket takes without a reader.
    writeFileSync(file, `console.log("${Array.from({ length: 60_000 }, (_, n) => n).join(" ")}");`);
    const { pid, stdout } = spawn(process.execPath, [...SERVE, "1", folder], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((listens) => stdout.once("data", listens));
    const busy = join(folder, `${pid}.busy`);
    const idle = join(folder, `${pid}.idle`);
    const isIdle = () => readdirSync(folder).includes(basename(idle));
    /** Asks for a build and leaves the answer unread. */
    const call = async (): Promise<Socket> => {
      const socket = connect({ path: busy, allowHalfOpen: true });
      socket.end(serialize({ directory: folder, file, module: false, prefer: "quick-build" }));
      await expect.poll(isIdle, { timeout: 60_000 }).toBe(true);
      return socket;
    };
    const answerOf = async (socket: Socket) =>
      deserialize(Buffer.concat(await Array.fromAsync(socket as AsyncIterable<Buffer>))) as Build;

    const first = await call();
    renameSync(idle, busy);
    const second = await call();
    for (const socket of [first, second])
      expect(await answerOf(socket)).toMatchObject({ binary: expect.any(Uint8Array) });
    await expect.poll(() => alive(pid!)).toBe(false);
  });
});
