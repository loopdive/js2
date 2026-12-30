// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #639. Plan the boundary before erasing TypeScript, link it after core optimization. */
import type { MultiTypedAST } from "../../checker/index.js";
import type { CompileOptions, CompileResult } from "../../index.js";
import { COMPONENT_ADAPTER } from "../../shared/contracts/value-bridge-abi.js";
import { type Preview3Version, wasiFormat } from "../../shared/contracts/wasi-version.js";
import { isWasiCommand, requestedCompileTarget } from "../../target-profile.js";
import type { ts } from "../../ts-api.js";
import type { BridgedExport } from "../../value-bridge-exports.js";
import { adapterFor } from "./adapter.js";
import { componentBridge } from "./bridge.js";
import { clockAdapter, isClock, type ClockAdapter } from "./clocks.js";
import { compose } from "./compose.js";
import { type ComponentWorld, componentWorld } from "./world.js";

export interface ComponentPlan {
  bridge?: ReturnType<typeof componentBridge>;
  finish: (binary: Uint8Array) => Promise<Pick<CompileResult, "component" | "wit" | "componentJspi">>;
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
  const settings = typeof options.component === "object" ? options.component : undefined;
  const world = componentWorld(ast, targets, lost, options.wit, settings?.jspi);
  // A narrower inferred result can use a numeric core export (e.g. number or
  // undefined). Ask for the existing handle entry as well when WIT needs it.
  const bridge = componentBridge(world);
  if (bridge.handles.size && options.hostBridge === "off")
    throw new Error("this component requires the value bridge, remove --host-bridge off");
  return {
    bridge: options.component || world.imports.length ? bridge : undefined,
    finish: async (binary) => {
      const names = checkImports(
        binary,
        false,
        world.imports.length > 0 || world.resources.some((r) => typeof r !== "string"),
      );
      const clock = clockAdapter(names);
      const wit = clock.wit(world.wit);
      if (!options.component) return { wit };
      const wrapped = await wrapComponent(binary, { ...world, wit, clock, links: settings?.link });
      if (!world.jspi) return wrapped;
      return {
        ...wrapped,
        componentJspi: {
          asyncMode: "jspi" as const,
          asyncImports: settings?.link ? [] : asyncNames(world.imports),
          asyncExports: asyncNames(world.functions, world.guest.size ? "objects" : undefined),
        },
      };
    },
  };
}

/** Link existing Preview 1 commands, including the upstream WASI test programs, just like compiler output. */
export function planWasiCommand(options: CompileOptions): ComponentPlan {
  if (typeof options.component === "object") throw new Error("WASI commands define their own imports");
  if (!options.component) throw new Error("use --component --wit to describe a WASI Preview 2 command");
  if (typeof options.wit === "object") throw new Error("the WASI command defines its own WIT package and world");
  const format = wasiFormat(options.wasiVersion ?? "0.2");
  if (format === "0.1") throw new Error("WASI 0.1 is a core module");
  return { finish: (binary) => wrapComponent(binary, format) };
}

function asyncNames(functions: ComponentWorld["functions"], scope?: string) {
  return functions
    .filter((fn) => fn.async)
    .map((fn) => {
      const group = (fn.group ?? scope)?.replace(/^%/, "");
      return (group ? group + "#" : "") + fn.name.replace(/^%/, "");
    });
}

function checkImports(binary: Uint8Array, command: boolean, linked = false) {
  const core = new WebAssembly.Module(binary as BufferSource);
  const imports = WebAssembly.Module.imports(core);
  const unsupported = imports.filter(({ module, name }) =>
    command
      ? module !== "wasi_snapshot_preview1"
      : !isClock(module, name) && !(linked && module === COMPONENT_ADAPTER.module && name === COMPONENT_ADAPTER.name),
  );
  if (unsupported.length)
    throw new Error(
      `Unmapped component imports: ${unsupported.map(({ module, name }) => module + "." + name).join(", ")}`,
    );
  return new Set(imports.map((i) => i.name));
}

async function wrapComponent(
  binary: Uint8Array,
  world:
    | "0.2"
    | Preview3Version
    | (ComponentWorld & { clock: ClockAdapter; links?: Readonly<Record<string, Uint8Array>> }),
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
  const { wat, core } = adapterFor(world, world.clock, binary);
  const adapter = await jco.componentEmbed({
    binary: await jco.parse(wat),
    witSource: world.wit,
    stringEncoding: world.jspi ? "utf8" : "utf16",
  });
  const component = await jco.componentNew(core, [[COMPONENT_ADAPTER.module, adapter]]);
  if (world.links) return compose(jco, world, component, world.links);
  return { component, wit: world.wit };
}

async function preview2Command(binary: Uint8Array, jco: typeof import("@bytecodealliance/jco")) {
  checkImports(binary, true);
  // The existing Preview 1 command owns _start. Use the same adapter as scripts/wasi-p2-component.mjs.
  const { readFile } = await import("node:fs/promises");
  const command = await readFile(jco.preview1AdapterCommandPath());
  return jco.componentNew(binary, [["wasi_snapshot_preview1", command]]);
}
