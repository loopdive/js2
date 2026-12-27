// Programs for the native mode in WebAssembly's text form, run by this machine and by V8.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import wabtFactory from "wabt";
import {
  buildExecutable,
  findClang,
  LINK,
  type NativeOptions,
  nativeSources,
  type ProgramMain,
  runClang,
} from "../src/native/build-executable.js";

const FEATURES = {
  simd: true,
  threads: true,
  exceptions: true,
  multi_memory: true,
  tail_call: true,
  sat_float_to_int: true,
};

export async function assemble(text: string): Promise<Uint8Array> {
  const wabt = await wabtFactory();
  const parsed = wabt.parseWat("program.wat", text, FEATURES);
  try {
    parsed.validate(FEATURES);
    return parsed.toBinary({ write_debug_names: true }).buffer;
  } finally {
    parsed.destroy();
  }
}

export interface Finished {
  readonly stdout: Buffer;
  readonly stderr: string;
  readonly status: number | null;
}
export interface NativeProgram {
  readonly file: string;
  run(args?: readonly string[], input?: string): Finished;
  remove(): void;
}
export function nativeProgram(binary: Uint8Array, options?: NativeOptions, main?: ProgramMain): NativeProgram {
  return builtProgram((file) => buildExecutable(binary, file, options, main));
}

/** The same without clang's optimizer, which takes minutes for a program that starts several others. */
export function unoptimizedNativeProgram(binary: Uint8Array): NativeProgram {
  return builtProgram((file) => {
    const parts = Object.entries(nativeSources(binary)).map(([name, text]) => {
      const part = join(dirname(file), name);
      writeFileSync(part, text);
      return part;
    });
    runClang(findClang(process.env.CC?.trim()), ["-O0", ...parts, "-o", file, ...LINK]);
  });
}

function builtProgram(build: (file: string) => void): NativeProgram {
  const folder = mkdtempSync(join(tmpdir(), "js2-native-test-"));
  const file = join(folder, "program");
  build(file);
  return {
    file,
    run: (args = [], input = "") => {
      const { stdout, stderr, status } = spawnSync(file, args, { input });
      return { stdout, stderr: String(stderr), status };
    },
    remove: () => rmSync(folder, { recursive: true }),
  };
}

/** The bytes that `binary` writes with `fd_write`, when V8 runs it. */
export function writtenInV8(binary: Uint8Array): Buffer {
  const written: Buffer[] = [];
  const memory = (): ArrayBuffer => (instance.exports.memory as WebAssembly.Memory).buffer;
  const instance = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), {
    wasi_snapshot_preview1: {
      fd_write: (_: number, list: number, count: number, done: number) => {
        const view = new DataView(memory());
        let length = 0;
        for (let i = 0; i < count; i++) {
          const size = view.getUint32(list + 8 * i + 4, true);
          written.push(
            Buffer.from(
              memory()
                .slice(view.getUint32(list + 8 * i, true))
                .slice(0, size),
            ),
          );
          length += size;
        }
        view.setUint32(done, length, true);
        return 0;
      },
    },
  });
  (instance.exports._start as () => void)();
  return Buffer.concat(written);
}
