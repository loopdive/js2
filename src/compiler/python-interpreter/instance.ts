// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython running inside of the compiler (`scripts/cpython-interpreter/`), up to the point where a program goes on. */
import { callbacks } from "./callbacks.js";
import { TYPE } from "../../emit/opcodes.js";
import { interpreterMemory, type SharedImport } from "../../link/shared-snapshot.js";
import { SharedLibraries } from "../../link/shared-libraries.js";
import { withStoredMemory } from "../../link/stored-memory.js";
import { EMBEDDER_RANDOM } from "../../shared/contracts/host-random.js";
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK } from "../../shared/contracts/host-time.js";

/** `--stack-first` in `build.sh`: below lies the stack, which is empty between two calls. */
const STACK_SIZE = 16 * 1024 * 1024;

/** The other exports are for the parts of packages in C. */
const EXPORTS_OF_A_PROGRAM = /^(?:memory$|wasi_thread_start$|_initialize$|js2_|__module_init$|__std(?:out|err)_)/;

interface InterpreterExports {
  readonly memory: WebAssembly.Memory;
  _initialize(): void;
  readonly __indirect_function_table: WebAssembly.Table;
  js2_add_callback(address: number, argument: number, kind: number): number;
  js2_add_initializer(file: number, name: number, address: number, arity: number): number;
  js2_start(): void;
  js2_allocate(size: number): number;
  js2_add_file(name: number, nameLength: number, data: number, size: number): number;
  js2_file_at(place: number): number;
  js2_run(code: number): number;
  js2_set_main(name: number): void;
}

/** A writable cache for the compiler's disposable instance only. */
const BYTECODE = "bytecode";

// A frozen import bypasses the file loader. Compile its installed source for readers
// of __cached__ such as pydoc, without running the module's top-level code again.
const FROZEN_SOURCES = `import sys, _imp
from _frozen_importlib_external import SourceFileLoader
for name in _imp._frozen_module_names():
    spec = getattr(sys.modules.get(name), "__spec__", None)
    if getattr(spec, "origin", None) != "frozen":
        continue
    path = getattr(spec.loader_state, "filename", None)
    if path:
        try:
            SourceFileLoader(name, path).get_code(name)
        except FileNotFoundError:
            pass`;

/** The four words returned by js2_file_at until its next call, for the name and the file contents. */
type FileInMemory = readonly [name: number, length: number, data: number, size: number];

const utf8 = new TextEncoder();
const decoder = new TextDecoder();

export class RunningInterpreter {
  private libraries?: SharedLibraries;
  private guard?: number;

  private constructor(
    private readonly module: Uint8Array,
    private readonly exports: InterpreterExports,
    private readonly asked: { times: number },
    private readonly shared?: SharedImport,
  ) {}

  /** `module`: the interpreter as it was built, or what {@link stored} answered. */
  static async open(module: Uint8Array): Promise<RunningInterpreter> {
    const asked = { times: 0 };
    const answer = (): number => {
      asked.times++;
      return 0;
    };
    const names = [EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK, EMBEDDER_RANDOM].map(({ name }) => name);
    const env: WebAssembly.ModuleImports = Object.fromEntries(names.map((name) => [name, answer]));
    const imports: WebAssembly.Imports = { [EMBEDDER_RANDOM.module]: env };
    const shared = interpreterMemory(module);
    if (shared) {
      env.memory = new WebAssembly.Memory(shared);
      imports.wasi = {
        "thread-spawn": () => {
          throw new Error("Cannot spawn a thread while preparing a Python snapshot");
        },
      };
    }
    const { instance } = await WebAssembly.instantiate(module as BufferSource, imports);
    return new RunningInterpreter(module, instance.exports as unknown as InterpreterExports, asked, shared);
  }

  /**
   * Only for the interpreter as it was built, whose files are there by then. `extensions`: the parts of packages in C, by
   * their file path in the guest.
   */
  start(extensions: ReadonlyMap<string, Uint8Array>): void {
    this.exports._initialize();
    if (extensions.size) this.loadExtensions(extensions);
    this.exports.js2_start();
  }

  private loadExtensions(extensions: ReadonlyMap<string, Uint8Array>): void {
    const { memory, __indirect_function_table: table, js2_allocate: allocate } = this.exports;
    if (!table) throw new Error("Python needs a function table for dynamically linked extensions");
    this.libraries = new SharedLibraries({
      exports: this.exports as unknown as WebAssembly.Exports,
      memory,
      table,
      allocate,
    });
    for (const [path, library] of extensions) this.addExtension(this.libraries, path, library);
  }

  /** CPython selects the entry point from the requested module name, which may differ from the filename. */
  private addExtension(libraries: SharedLibraries, path: string, library: Uint8Array): void {
    const arities = new Map<string, number>();
    const entries = libraries.load(path, library, (symbol, type) => {
      if (!symbol || symbol.includes("\0") || symbol.startsWith("__wasm_") || symbol === "wasi_thread_start")
        return false;
      if (type) arities.set(symbol, type.params.length);
      if (!/^PyInitU?_.+$/u.test(symbol)) return true;
      if (!type || type.params.length || type.results.length !== 1 || type.results[0] !== TYPE.i32)
        throw new Error(`${path}: ${symbol} must take no arguments and return a Python object pointer`);
      return true;
    });
    for (const { address, argument, kind } of callbacks(path, library, entries, arities))
      if (!this.exports.js2_add_callback(address, argument, kind))
        throw new Error(`Could not register callback in ${path}`);
    const file = this.install(path, library).file;
    for (const [symbol, address] of entries)
      if (!this.exports.js2_add_initializer(file, this.bytes(utf8.encode(symbol)), address, arities.get(symbol) ?? -1))
        throw new Error(`Could not register ${symbol} for ${path}`);
  }

  /** System TZif files live outside the importable standard library. */
  addLibraryFile(path: string, data: string | readonly number[]): void {
    const name = path.startsWith("usr/share/zoneinfo/") ? path : "python/lib/python3.14/" + path;
    this.addFile(name, typeof data === "string" ? utf8.encode(data) : new Uint8Array(data));
  }

  /** The address of the file's contents, also in a snapshot taken before the program runs. */
  addFile(name: string, contents: Uint8Array): number {
    return this.install(name, contents).address;
  }

  /** The file identity survives path changes. The compiler also needs direct access to some file contents. */
  private install(name: string, contents: Uint8Array): { file: number; address: number } {
    const path = utf8.encode(name);
    const at = this.bytes(path);
    const address = this.bytes(contents);
    const file = this.exports.js2_add_file(at, path.length, address, contents.length);
    return { file, address };
  }

  /** The file that the module runs when its host starts it. */
  setMain(name: string): void {
    this.exports.js2_set_main(this.bytes(utf8.encode(name)));
  }

  /**
   * Runs code whose effect does not depend on when it runs. False: it does, because it asked for the time or for random
   * bits, or an exception ended it. The state is of no use then.
   */
  run(code: string): boolean {
    const before = this.asked.times;
    return this.exports.js2_run(this.bytes(utf8.encode(code))) === 0 && this.asked.times === before;
  }

  /** Runs compiler setup that may call the clock or request random bits. */
  prepare(code: string): void {
    this.exports.js2_run(this.bytes(utf8.encode(code)));
  }

  /** Keep the program state and transfer only the cached files from the disposable instance. */
  async withBytecode(statements: readonly string[]): Promise<RunningInterpreter> {
    const module = this.stored();
    this.prepare(`import sys; sys.pycache_prefix = "/${BYTECODE}"; sys.dont_write_bytecode = False`);
    for (const statement of statements) this.run(statement);
    this.prepare(FROZEN_SOURCES);
    const saved = await RunningInterpreter.open(module);
    for (const [path, data] of this.cachedFiles()) saved.addFile(path, data);
    return saved;
  }

  /** The caller copies each view into a separate instance before requesting the next file. */
  private *cachedFiles(): Generator<readonly [string, Uint8Array]> {
    const { memory, js2_file_at: fileAt } = this.exports;
    for (let place = 0, file = fileAt(0); file; file = fileAt(++place)) {
      const [name, length, data, size] = new Uint32Array(memory.buffer, file, 4) as unknown as FileInMemory;
      const path = decoder.decode(new Uint8Array(memory.buffer, name, length));
      if (!path.startsWith(BYTECODE + "/") || !path.endsWith(".pyc")) continue;
      const base = path.lastIndexOf("/") + 1;
      const target = path.slice(BYTECODE.length + 1, base) + "__pycache__/" + path.slice(base);
      yield [target, new Uint8Array(memory.buffer, data, size)];
    }
  }

  /** A module that goes on from here. */
  stored(): Uint8Array {
    // Linking can move the memory import behind the function imports.
    const module = this.libraries?.joinedTo(this.module) ?? this.module;
    const memory = module === this.module ? this.shared : interpreterMemory(module);
    // Allocating the permanent word may grow memory. Take the view afterwards.
    const shared = memory && {
      ...memory,
      guard: (this.guard ??= memory.previous?.guard ?? this.exports.js2_allocate(4) >>> 0),
    };
    return withStoredMemory(
      module,
      new Uint8Array(this.exports.memory.buffer),
      STACK_SIZE,
      (name) => EXPORTS_OF_A_PROGRAM.test(name),
      shared,
    );
  }

  /** The address of a copy in the interpreter's memory, with a zero behind it as C's texts have. */
  private bytes(data: Uint8Array): number {
    const address = this.exports.js2_allocate(data.length + 1);
    const memory = new Uint8Array(this.exports.memory.buffer);
    memory.set(data, address);
    memory[address + data.length] = 0;
    return address;
  }
}
