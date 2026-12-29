// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython running inside of the compiler (`scripts/cpython-interpreter/`), up to the point where a program goes on. */
import { SharedLibraries } from "../../link/shared-libraries.js";
import { withStoredMemory } from "../../link/stored-memory.js";
import { EMBEDDER_RANDOM } from "../../shared/contracts/host-random.js";
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK } from "../../shared/contracts/host-time.js";

/** `--stack-first` in `build.sh`: below lies the stack, which is empty between two calls. */
const STACK_SIZE = 16 * 1024 * 1024;

/** The other exports are for the parts of packages in C. */
const EXPORTS_OF_A_PROGRAM = /^(?:memory$|_initialize$|js2_|__module_init$|__std(?:out|err)_)/;

interface InterpreterExports {
  readonly memory: WebAssembly.Memory;
  _initialize(): void;
  readonly __indirect_function_table: WebAssembly.Table;
  js2_add_extension(name: number, initialize: number): void;
  js2_start(): void;
  js2_allocate(size: number): number;
  js2_add_file(name: number, nameLength: number, data: number, size: number): void;
  js2_file_at(place: number): number;
  js2_run(code: number): number;
  js2_set_main(name: number): void;
}

/** A writable cache for the compiler's disposable instance only. */
const BYTECODE = "bytecode";

/** The four words returned by js2_file_at until its next call, for the name and the file contents. */
type FileInMemory = readonly [name: number, length: number, data: number, size: number];

const utf8 = new TextEncoder();
const decoder = new TextDecoder();

export class RunningInterpreter {
  private libraries?: SharedLibraries;

  private constructor(
    private readonly module: Uint8Array,
    private readonly exports: InterpreterExports,
    private readonly asked: { times: number },
  ) {}

  /** `module`: the interpreter as it was built, or what {@link stored} answered. */
  static async open(module: Uint8Array): Promise<RunningInterpreter> {
    const asked = { times: 0 };
    const answer = (): number => {
      asked.times++;
      return 0;
    };
    const names = [EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK, EMBEDDER_RANDOM].map(({ name }) => name);
    const { instance } = await WebAssembly.instantiate(module as BufferSource, {
      [EMBEDDER_RANDOM.module]: Object.fromEntries(names.map((name) => [name, answer])),
    });
    return new RunningInterpreter(module, instance.exports as unknown as InterpreterExports, asked);
  }

  /**
   * Only for the interpreter as it was built, whose files are there by then. `extensions`: the parts of packages in C, by
   * the name of their module.
   */
  start(extensions: ReadonlyMap<string, Uint8Array>): void {
    const { memory, __indirect_function_table: table, js2_allocate: allocate } = this.exports;
    this.exports._initialize();
    this.libraries = new SharedLibraries({
      exports: this.exports as unknown as WebAssembly.Exports,
      memory,
      table,
      allocate,
    });
    for (const [name, library] of extensions) {
      const place = this.libraries.load(name, library, `PyInit_${name.slice(name.lastIndexOf(".") + 1)}`);
      this.exports.js2_add_extension(this.bytes(utf8.encode(name)), place);
    }
    this.exports.js2_start();
  }

  /** The address of the file's contents, also in a snapshot taken before the program runs. */
  addFile(name: string, contents: Uint8Array): number {
    const path = utf8.encode(name);
    const at = this.bytes(path);
    const address = this.bytes(contents);
    this.exports.js2_add_file(at, path.length, address, contents.length);
    return address;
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

  /** Runs code of the library that `__module_init` in `program.c` does again. */
  prepare(code: string): void {
    this.exports.js2_run(this.bytes(utf8.encode(code)));
  }

  /** What runs of these statements, as bytecode in files, from which a program loads it faster. No good for more after it. */
  bytecodeOf(statements: readonly string[]): Map<string, Uint8Array> {
    this.prepare(`import sys; sys.pycache_prefix = "/${BYTECODE}"; sys.dont_write_bytecode = False`);
    for (const statement of statements) this.run(statement);
    return new Map(this.cachedFiles());
  }

  /** Install the cache beside each source in the program, where CPython looks by default. */
  private *cachedFiles(): Generator<readonly [string, Uint8Array]> {
    const { memory, js2_file_at: fileAt } = this.exports;
    for (let place = 0, file = fileAt(0); file; file = fileAt(++place)) {
      const [name, length, data, size] = new Uint32Array(memory.buffer, file, 4) as unknown as FileInMemory;
      const path = decoder.decode(new Uint8Array(memory.buffer, name, length));
      if (!path.startsWith(BYTECODE + "/") || !path.endsWith(".pyc")) continue;
      const base = path.lastIndexOf("/") + 1;
      const target = path.slice(BYTECODE.length + 1, base) + "__pycache__/" + path.slice(base);
      yield [target, new Uint8Array(memory.buffer).slice(data, data + size)];
    }
  }

  /** A module that goes on from here. */
  stored(): Uint8Array {
    return withStoredMemory(
      this.libraries?.joinedTo(this.module) ?? this.module,
      new Uint8Array(this.exports.memory.buffer),
      STACK_SIZE,
      (name) => EXPORTS_OF_A_PROGRAM.test(name),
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
