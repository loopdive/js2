// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython running inside of the compiler (`scripts/cpython-interpreter/`), up to the point where a program goes on. */
import { withStoredMemory } from "../../link/stored-memory.js";
import { EMBEDDER_RANDOM } from "../../shared/contracts/host-random.js";
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK } from "../../shared/contracts/host-time.js";

/** `--stack-first` in `build.sh`: below lies the stack, which is empty between two calls. */
const STACK_SIZE = 16 * 1024 * 1024;

interface InterpreterExports {
  readonly memory: WebAssembly.Memory;
  _initialize(): void;
  js2_start(): void;
  js2_allocate(size: number): number;
  js2_add_file(name: number, nameLength: number, data: number, size: number): void;
  js2_run(code: number): number;
  js2_set_main(name: number): void;
}

const utf8 = new TextEncoder();

export class RunningInterpreter {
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

  /** Only for the interpreter as it was built, whose files are there by then. */
  start(): void {
    this.exports._initialize();
    this.exports.js2_start();
  }

  addFile(name: string, contents: Uint8Array): void {
    const path = utf8.encode(name);
    this.exports.js2_add_file(this.bytes(path), path.length, this.bytes(contents), contents.length);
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

  /** A module that goes on from here. */
  stored(): Uint8Array {
    return withStoredMemory(this.module, new Uint8Array(this.exports.memory.buffer), STACK_SIZE);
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
