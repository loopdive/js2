// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10373. Exercise Node's own options and warning modules without a checkout or network access.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { constants, createContext, runInContext } from "node:vm";
import { afterAll, describe, expect, it } from "vitest";
import { END, nodeLibraryScript } from "../scripts/node-lib/commonjs.mts";
import { NodeLibrary } from "../scripts/node-lib/lib-source.mts";
import { startupOptions } from "../scripts/node-lib/startup-options.mts";
import { loadTestGraph } from "../scripts/node-tests/graph.mts";
import { NODE_SCRIPT_OPTIONS } from "../scripts/node-tests/stored-library.mts";
import { decodeLibrary } from "../src/compiler/program-library.js";
import { FILES, MODULE_IDS, STAND_INS } from "../src/node-library/generated/node-files.js";
import { createRandomHost } from "../src/runtime/random-host.js";
import { compileOnLibrary } from "./helpers/program-on-library.js";
import { storedLibrary } from "./helpers/stored-library.js";

const root = mkdtempSync(join(tmpdir(), "js2-startup-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

// Use the checked-in library sources with the CommonJS loader from scripts/.
class Library extends NodeLibrary {
  override ids(): string[] {
    return [...MODULE_IDS];
  }

  protected override text(id: string, standIn: boolean): string | undefined {
    // The reduced distribution lists the iterator modules but omits their source.
    if (!standIn && (id === "stream/iter" || id === "zlib/iter")) return `module.exports = '${id}';`;
    return (standIn ? STAND_INS : FILES)[id];
  }
}
const library = new Library(root);

function graph(flags: string, body: string) {
  const file = join(root, "main.js");
  writeFileSync(file, `// Flags: ${flags}\n'use strict';\n${body}`);
  return loadTestGraph(file, root, library);
}

/** Run a fresh instance, keeping the program's output and the default warning handler's output separate. */
function run(...scripts: string[]) {
  const log: string[] = [];
  const warnings: string[] = [];
  const context = createContext(constants.DONT_CONTEXTIFY);
  Object.assign(context, {
    console: { log: (line: string) => log.push(line), error: (line: string) => warnings.push(line) },
    __js2wasm_has_slot: () => false,
    __js2wasm_slot() {},
    __js2wasm_async_context() {},
    __js2wasm_track_rejections() {},
    __js2wasm_run_jobs() {},
  });
  for (const script of scripts) runInContext(script, context);
  expect(log.at(-1)).toBe(END + "null");
  return { log: log.slice(0, -1), warnings };
}

function whole(flags: string, body: string) {
  const { files, entryKey } = graph(flags, body).script!.whole();
  return run(files[entryKey]!);
}

describe("#10373 Node startup options", () => {
  it("only imports entropy and reserves the compiler call for the library", { timeout: 300_000 }, async () => {
    const builtin = "Math.bits = () => __js2b_random_bits();";
    const stored = await storedLibrary(builtin, "js", {
      asksHost: NODE_SCRIPT_OPTIONS.hostServices,
      besideLinear: true,
    });
    const source = `
      if (!Number.isInteger(Math.bits())) throw Error("missing entropy");
      if (!Number.isFinite(Date.now())) throw Error("missing clock");
      try { __js2b_random_bits(); throw Error("visible compiler call"); }
      catch (error) { if (!(error instanceof ReferenceError)) throw error; }`;
    for (const extra of [{}, { libraryLink: "dynamic" }, { target: "linear", backend: "linear" }] as const) {
      const options = { ...NODE_SCRIPT_OPTIONS, ...extra };
      const result = await compileOnLibrary(source, decodeLibrary(stored), options);
      expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
      const imports: WebAssembly.Imports = { env: { __random_bits: createRandomHost() } };
      const host: WebAssembly.ModuleImportDescriptor[] = [];
      const load = (bytes: Uint8Array) => {
        const module = new WebAssembly.Module(bytes as BufferSource);
        host.push(...WebAssembly.Module.imports(module).filter(({ module }) => module === "env"));
        return new WebAssembly.Instance(module, imports);
      };
      const linked = result.libraryModule;
      if (linked) imports[linked.name] = load(linked.binary).exports;
      load(result.binary);
      expect(host).toEqual([{ module: "env", name: "__random_bits", kind: "function" }]);
    }
  });

  it("preserves order and duplicates but resolves switches and repeatable options like Node", () => {
    const args = [
      "--no_warnings",
      "--warnings",
      "--no-warnings=false",
      "--trace-deprecation",
      "--no-trace-deprecation",
      "--disable-warning",
      "DEP0005",
      "--disable-warning=ExperimentalWarning",
      "--unhandled-rejections=strict",
      "--unhandled-rejections",
      "warn-with-error-code",
      "--warnings",
    ];
    expect(startupOptions(args)).toEqual({
      startup: {
        execArgv: args,
        values: {
          "--warnings": true,
          "--trace-deprecation": false,
          "--disable-warning": ["DEP0005", "ExperimentalWarning"],
          "--unhandled-rejections": "warn-with-error-code",
        },
      },
      unsupported: [],
    });
    expect(startupOptions(["--no-warnings=false"]).startup.values).toEqual({ "--warnings": false });
  });

  it("does not claim unknown flags, missing values or arguments after --", () => {
    expect(
      startupOptions([
        "--unhandled-rejections=never",
        "__no_warnings",
        "--disable-warning",
        "--no-warnings",
        "--",
        "--trace-warnings",
      ]),
    ).toEqual({
      startup: { execArgv: ["--no-warnings"], values: { "--warnings": false } },
      unsupported: ["--unhandled-rejections=never", "__no_warnings", "--disable-warning", "--", "--trace-warnings"],
    });
  });

  it("takes the bounds of the TLS versions that js2 speaks", () => {
    expect(startupOptions(["--tls-min-v1.1", "--tls-min-v1.2", "--tls-max-v1.3"])).toEqual({
      startup: {
        execArgv: ["--tls-min-v1.2", "--tls-max-v1.3"],
        values: { "--tls-min-v1.2": true, "--tls-max-v1.3": true },
      },
      unsupported: ["--tls-min-v1.1"],
    });
  });

  it("only exposes internals for an enabled switch and reports unsupported arguments", () => {
    const body = "require('internal/options');";
    const hidden = graph("--disable-warning=--expose-internals --unknown", body);
    expect(hidden.unverified).toContain("unsupported Node argument: --unknown");
    expect(hidden.missingModules).toContain("internal/options");
    expect(graph("--expose-internals --no-expose-internals", body).missingModules).toContain("internal/options");
    expect(graph("--expose_internals", body).missingModules).toEqual([]);
  });

  it("passes the original arguments separately from Node's options and exposes only active aliases", () => {
    const flags =
      "--expose-internals --pending-deprecation --trace_warnings --throw-deprecation --unhandled-rejections=warn";
    const { log } = whole(
      flags,
      `
      const { getOptionValue } = require('internal/options');
      console.log(process.execArgv.join(' '));
      process.execArgv.length = 0;
      console.log(JSON.stringify([
        getOptionValue('--pending-deprecation'), getOptionValue('--no-trace-warnings'),
        getOptionValue('--unhandled-rejections'), process.throwDeprecation,
        Object.hasOwn(process, 'noDeprecation'), Object.hasOwn(process, 'noProcessWarnings'),
        Object.getOwnPropertyDescriptor(process, 'traceProcessWarnings')
      ]));`,
    );
    expect(log[0]).toBe(flags);
    expect(JSON.parse(log[1]!)).toEqual([
      true,
      false,
      "warn",
      true,
      false,
      false,
      { value: true, writable: false, configurable: true, enumerable: true },
    ]);
  });

  it("delivers warnings to listeners with the reporter disabled, and isolates instances of one library", () => {
    const body = `
      console.log(String(process.listenerCount('warning')));
      process.on('warning', (warning) => console.log(warning.code));
      process.emitWarning('first', 'Warning', 'W1');
      process.emitWarning('second', 'DeprecationWarning', 'D2');`;
    const first = graph("--no-warnings", body).script!;
    const shared = nodeLibraryScript(library, first.parts.builtins, root);
    expect(run(shared, first.onLibrary())).toEqual({ log: ["0", "W1", "D2"], warnings: [] });
    const filtered = graph("--disable-warning=W1 --no-deprecation", body).script!;
    expect(run(shared, filtered.onLibrary())).toEqual({ log: ["1", "W1"], warnings: [] });
    const defaults = run(shared, graph("", body).script!.onLibrary());
    expect(defaults.log).toEqual(["1", "W1", "D2"]);
    expect(defaults.warnings).toEqual([
      expect.stringContaining("[W1] Warning: first"),
      expect.stringContaining("[D2] DeprecationWarning: second"),
    ]);
  });

  it("throws a deprecation on the next tick as requested", () => {
    expect(
      whole(
        "--throw-deprecation",
        `
      process.on('uncaughtException', e => console.log(e.name));
      process.emitWarning('later', 'DeprecationWarning');
      console.log('first');`,
      ),
    ).toEqual({ log: ["first", "DeprecationWarning"], warnings: [] });
  });

  it("uses the Web Streams constructors exported by Node", () => {
    const { log } = whole(
      "",
      `
      const streams = require('node:stream/web');
      console.log(JSON.stringify([TransformStream === streams.TransformStream,
        new TransformStream().readable instanceof ReadableStream,
        new TransformStream().writable instanceof WritableStream,
        Object.getOwnPropertyDescriptor(globalThis, 'TransformStream').enumerable]));`,
    );
    expect(JSON.parse(log[0]!)).toEqual([true, true, true, false]);
  });

  it("resolves Node's Web Crypto globals with the same identity and read-only getter", () => {
    const { log } = whole(
      "--expose-internals",
      `
      const web = require('internal/crypto/webcrypto');
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
      console.log(JSON.stringify([globalThis.crypto === web.crypto, crypto instanceof Crypto,
        CryptoKey === web.CryptoKey, crypto.subtle instanceof SubtleCrypto,
        descriptor.enumerable, descriptor.set === undefined]));
      try { descriptor.get.call({}); } catch (e) { console.log(e.code); }`,
    );
    expect(JSON.parse(log[0]!)).toEqual([true, true, true, true, true, true]);
    expect(log[1]).toBe("ERR_INVALID_THIS");
  });
});

describe("#10993 iterable stream modules", () => {
  const enable = "--experimental-stream-iter";
  const disable = "--no-experimental-stream-iter";
  const ids = ["stream/iter", "zlib/iter"];

  it("uses the last switch for CommonJS, ES imports and resolution-only requests", () => {
    const body = "require('stream/iter'); require('node:zlib/iter');";
    const imports = "import 'node:stream/iter'; import 'zlib/iter';";
    for (const source of [body, imports]) {
      for (const flags of ["", enable + " " + disable, "--disable-warning=" + enable])
        expect(graph(flags, source).missingModules).toEqual(ids);
      const enabled = graph(disable + " --experimental_stream_iter", source);
      expect(enabled.missingModules).toEqual([]);
      expect(enabled.unverified).toEqual([]);
    }
    const lookups = "console.log(require.resolve('node:stream/iter') + ' ' + require.resolve('zlib/iter'));";
    expect(graph(disable, lookups).unverified).toHaveLength(2);
    expect(whole(enable, lookups).log).toEqual(["node:stream/iter zlib/iter"]);
  });

  it("keeps the enabled names local to the launch and preserves scheme rules", () => {
    const inspect = `
      const { Module } = require('internal/modules/cjs/loader');
      console.log(JSON.stringify(['stream/iter', 'zlib/iter', 'node:stream/iter', 'node:zlib/iter',
        'quic', 'node:test', 'test'].map(id => [Module.isBuiltin(id), Module.builtinModules.includes(id)])));`;
    for (const enabled of [true, false]) {
      const flags = "--expose-internals " + (enabled ? enable : disable);
      expect(JSON.parse(whole(flags, inspect).log[0]!)).toEqual([
        [enabled, enabled],
        [enabled, enabled],
        [enabled, false],
        [enabled, false],
        [false, false],
        [true, true],
        [false, false],
      ]);
    }
  });

  it("takes precedence over a local package only while enabled", () => {
    const pkg = join(root, "node_modules/stream");
    mkdirSync(pkg, { recursive: true });
    const file = join(pkg, "iter.js");
    writeFileSync(file, "'use strict'; module.exports = 'local';");
    try {
      const source = "console.log(require('stream/iter'));";
      expect(whole(disable, source).log).toEqual(["local"]);
      expect(whole(enable, source).log).toEqual(["stream/iter"]);
    } finally {
      rmSync(file);
    }
  });
});
