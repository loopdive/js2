// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #639. Plan the boundary before erasing TypeScript, link it after core optimization. */
import type { MultiTypedAST } from "../../checker/index.js";
import type { CompileOptions, CompileResult } from "../../index.js";
import { type Preview3Version, wasiFormat } from "../../shared/contracts/wasi-version.js";
import { isWasiCommand, requestedCompileTarget } from "../../target-profile.js";
import type { ts } from "../../ts-api.js";
import type { BridgedExport } from "../../value-bridge-exports.js";
import { adapterFor } from "./adapter.js";
import { withBoundaryMemory } from "./memory.js";
import { type ComponentWorld, componentWorld } from "./world.js";

export interface ComponentPlan {
  handles?: ReadonlySet<string>;
  finish: (binary: Uint8Array) => Promise<Pick<CompileResult, "component" | "wit">>;
}

export function planComponent(
  ast: MultiTypedAST,
  targets: readonly BridgedExport[],
  lost: readonly ts.Symbol[],
  options: CompileOptions,
): ComponentPlan {
  if (
    options.besideNative ||
    options.libraryLink === "dynamic" ||
    options.besideLinear ||
    options.deferTopLevelInit ||
    options.jsStringBuiltins ||
    options.regExpLink === "separate"
  )
    throw new Error("requires one self-initializing module without separate imports");
  if (isWasiCommand(options)) return planWasiCommand(options);
  if (requestedCompileTarget(options) !== "standalone")
    throw new Error("use --target standalone for libraries or --target wasi for commands");
  const world = componentWorld(ast, targets, lost, options.wit);
  // A narrower inferred result can use a numeric core export (e.g. number or
  // undefined). Ask for the existing handle entry as well when WIT needs it.
  const handles = new Set(world.functions.filter((fn) => !fn.direct).map((fn) => fn.coreName));
  if (handles.size && options.hostBridge === "off")
    throw new Error("this component requires the value bridge, remove --host-bridge off");
  return {
    handles: options.component ? handles : undefined,
    finish: async (binary) => {
      checkImports(binary, false);
      return options.component ? wrapComponent(binary, world) : { wit: world.wit };
    },
  };
}

/** Link existing Preview 1 commands, including the upstream WASI test programs, just like compiler output. */
export function planWasiCommand(options: CompileOptions): ComponentPlan {
  if (!options.component) throw new Error("use --component --wit to describe a WASI Preview 2 command");
  if (typeof options.wit === "object") throw new Error("the WASI command defines its own WIT package and world");
  const format = wasiFormat(options.wasiVersion ?? "0.2");
  if (format === "0.1") throw new Error("WASI 0.1 is a core module");
  return { finish: (binary) => wrapComponent(binary, format) };
}

function checkImports(binary: Uint8Array, command: boolean) {
  const core = new WebAssembly.Module(binary as BufferSource);
  const unsupported = WebAssembly.Module.imports(core).filter(
    ({ module }) => !command || module !== "wasi_snapshot_preview1",
  );
  if (unsupported.length)
    throw new Error(
      `Unmapped component imports: ${unsupported.map(({ module, name }) => module + "." + name).join(", ")}`,
    );
}

async function wrapComponent(
  binary: Uint8Array,
  world: ComponentWorld | "0.2" | Preview3Version,
): Promise<{ component: Uint8Array; wit: string }> {
  // Like Binaryen, jco is an optional tool. Keep its Wasm files out of the compiler bundles.
  const specifier = "@bytecodealliance/jco";
  const jco: typeof import("@bytecodealliance/jco") = await import(/* @vite-ignore */ specifier).catch((cause) => {
    throw new Error(`--component requires @bytecodealliance/jco@1.17.6 (${cause.message})`);
  });
  if (typeof world === "string") {
    const component =
      world === "0.2"
        ? await preview2Command(binary, jco)
        : await (await import("./preview3/command.js")).preview3Command(binary, jco.parse, world);
    return { component, wit: await jco.componentWit(component) };
  }
  const { memory, wat } = adapterFor(world);
  const adapter = await jco.componentEmbed({
    binary: await jco.parse(wat),
    witSource: world.wit,
    stringEncoding: "utf16",
  });
  const component = await jco.componentNew(memory ? withBoundaryMemory(binary) : binary, [["bindings", adapter]]);
  return { component, wit: world.wit };
}

async function preview2Command(binary: Uint8Array, jco: typeof import("@bytecodealliance/jco")) {
  checkImports(binary, true);
  // The existing Preview 1 command owns _start. Use the same adapter as scripts/wasi-p2-component.mjs.
  const { readFile } = await import("node:fs/promises");
  const command = await readFile(jco.preview1AdapterCommandPath());
  return jco.componentNew(binary, [["wasi_snapshot_preview1", command]]);
}
