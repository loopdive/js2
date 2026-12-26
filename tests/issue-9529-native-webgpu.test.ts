// #9529: `navigator.gpu` for calculations in native programs.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type CompileOptions, compile } from "../src/index.js";
import { NativeBuildError } from "../src/native/build-executable.js";
import { runWasiCommand } from "./helpers/wasi-command.js";
import { assemble, nativeProgram } from "./native-helpers.js";

/** The unpacked release of wgpu-native, on a machine that has one and a graphics processor or a driver that plays one. */
const { JS2_WGPU_NATIVE } = process.env;
const COMMAND: CompileOptions = { target: "linear", environment: "wasi", emitWat: false, optimize: false };
const WITH_WEBGPU: CompileOptions = { ...COMMAND, webgpu: true };

// These are programs of users, who get the IR path without asking for it.
beforeAll(() => void vi.stubEnv("JS2WASM_DEFAULT_PATH", undefined));
// A compile keeps the worker busy for seconds; its reports need a turn.
afterEach(() => new Promise((done) => setImmediate(done)));

const FIXTURES = resolve(import.meta.dirname, "fixtures/webgpu");

async function errorsOf(source: string, options: CompileOptions): Promise<string[]> {
  const { errors } = await compile(source, options);
  return errors.filter(({ severity }) => severity === "error").map(({ message }) => message);
}
describe("#9529: WebGPU in native programs", { timeout: 120_000 }, () => {
  it("is an error where the host has none", async () => {
    const [message] = await errorsOf("console.log(String(navigator.gpu));", COMMAND);
    expect(message).toMatch(/does not support 'navigator'/);
  });

  it("names what `navigator` has not, and gives a command no page", async () => {
    const source = "navigator.gpu; console.log(navigator.userAgent, document.title);";
    const messages = (await errorsOf(source, WITH_WEBGPU)).join("\n");
    expect(messages).toMatch(/'navigator\.userAgent'/);
    expect(messages).toMatch(/'document'/);
    expect((await errorsOf("console.log({} instanceof GPUTexture);", WITH_WEBGPU)).join()).toMatch(/'GPUTexture'/);
  });

  it("is for commands alone", async () => {
    const [message] = await errorsOf("export const f = () => 1;", { target: "standalone", webgpu: true });
    expect(message).toMatch(/'webgpu' for anything but a WASI command/);
  });

  it("leaves a `navigator` of the program alone", async () => {
    const source = `const navigator = { gpu: "own" }; console.log(navigator.gpu); export {};`;
    const { out } = await runWasiCommand(source, { compile: { ...WITH_WEBGPU, ir: undefined } });
    expect(out).toBe("own\n");
  });

  it("gives null on a machine without a graphics processor, also to typed programs", async () => {
    const source = `const adapter = await navigator.gpu.requestAdapter();
      console.log(String(adapter), String(GPUBufferUsage.STORAGE)); export {};`;
    const { out } = await runWasiCommand(source, {
      compile: { ...WITH_WEBGPU, ir: undefined, fileName: "program.ts" },
      imports: { js2: { webgpu: () => 0 } },
    });
    expect(out).toBe("null 128\n");
  });

  it("says what a folder without the library lacks", async () => {
    const binary = await assemble(`(module (memory (export "memory") 1) (func (export "_start")))`);
    expect(() => nativeProgram(binary, { webgpu: FIXTURES })).toThrow(NativeBuildError);
    expect(() => nativeProgram(binary, { webgpu: FIXTURES })).toThrow(/lib\/libwgpu_native/);
  });

  it("says that a program with WebGPU needs the library", async () => {
    const binary = await assemble(`(module (import "js2" "webgpu" (func (param i32 i32 i32) (result i32)))
      (memory (export "memory") 1) (func (export "_start")))`);
    expect(() => nativeProgram(binary)).toThrow(/--native-webgpu/);
  });

  it("asks for the folder on the command line", () => {
    const cli = resolve(import.meta.dirname, "../src/cli.ts");
    const { stderr, status } = spawnSync(process.execPath, ["--import", "tsx", cli, "a.js", "--native-webgpu"], {
      encoding: "utf8",
    });
    expect({ stderr, status }).toEqual({
      stderr: "error: --native-webgpu requires the folder of a release of wgpu-native\n",
      status: 1,
    });
  });
});

describe.runIf(JS2_WGPU_NATIVE)("#9529: calculations on the graphics processor", { timeout: 400_000 }, () => {
  it("runs shaders, moves data both ways and reports errors", async () => {
    const source = readFileSync(join(FIXTURES, "calculations.js"), "utf8");
    const { binary, errors } = await compile(source, { ...WITH_WEBGPU, fileName: "calculations.js", optimize: 1 });
    expect(errors.filter(({ severity }) => severity === "error")).toEqual([]);
    const program = nativeProgram(binary, { webgpu: JS2_WGPU_NATIVE });
    const { stdout } = program.run();
    program.remove();
    expect(String(stdout)).toBe(readFileSync(join(FIXTURES, "calculations.txt"), "utf8"));
  });
});
