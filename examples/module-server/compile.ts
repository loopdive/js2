/** Compiles a whole program to one WebAssembly module that imports nothing. */
import { compileMulti } from "../../src/index.ts";
import { optimizeBinaryAsync } from "../../src/optimize.ts";
import { isValueBridgeName, VALUE_BRIDGE_WRAPPER } from "../../src/shared/contracts/value-bridge-abi.ts";
import type { Program } from "./program.ts";

/** `quick` is there sooner, `optimized` is smaller and runs faster. */
export const BUILDS = ["quick", "optimized"] as const;
export type Build = (typeof BUILDS)[number];

export interface Compiled {
  binary: Uint8Array;
  /** The names of the functions that the program exports. */
  exports: string[];
}

export async function compileProgram({ entry, files }: Program, build: Build): Promise<Compiled> {
  const result = await compileMulti(files, entry, {
    allowJs: true,
    target: "standalone",
    // One memory for all files, so the compiler keeps a package from changing what the others rely on.
    guardKeys: true,
    freezeBuiltIns: true,
    // Large packages use a few things that the compiler does not know: they throw where the program reaches them.
    ir: true,
    ...(build === "quick" ? { prefer: "quick-build" } : {}),
  });
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  const binary = build === "quick" ? result.binary : await optimized(result.binary);
  // The program gets no clock, no network and no page: a server compiles it for anyone who asks.
  const module = new WebAssembly.Module(binary as BufferSource);
  const imports = WebAssembly.Module.imports(module);
  if (imports.length > 0) {
    throw new Error(`The program asks its host for ${imports.map(({ name }) => name).join(", ")}`);
  }
  const exports = WebAssembly.Module.exports(module)
    .filter(({ kind }) => kind === "function")
    .map(({ name }) => VALUE_BRIDGE_WRAPPER.exec(name)?.[3] ?? name)
    .filter((name) => !isValueBridgeName(name) && !name.startsWith("__"));
  return { binary, exports };
}

async function optimized(binary: Uint8Array): Promise<Uint8Array> {
  const result = await optimizeBinaryAsync(binary, { level: 3 });
  if (!result.optimized) throw new Error(result.warning ?? "wasm-opt changed nothing");
  return result.binary;
}
