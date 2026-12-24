// Compiles programs with isolated files and calls them like a host does.
import { compileIsolated, type IsolatedProgram, type IsolateOptions } from "../src/isolate/index.js";
import { compileMulti, requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";

async function compile(files: Record<string, string>, entry: string): Promise<Uint8Array> {
  const result = await compileMulti(files, entry, {
    allowJs: true,
    target: "linear",
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  const unsupported = requiredPreparedAbortBodies(result) ?? [];
  if (!result.success || unsupported.length > 0) {
    throw new Error(
      [...result.errors.map(({ message }) => message), ...unsupported.map(({ detail }) => detail)].join("\n"),
    );
  }
  return result.binary;
}

/** `app.js` is the entry. */
export const isolate = (files: Record<string, string>, boxOf?: IsolateOptions["boxOf"]): Promise<IsolatedProgram> =>
  compileIsolated(files, "app.js", { compile, boxOf });

type HostExports = Record<string, (value?: number) => number>;

/** Calls the first export of the entry with strings. The answer is a string, a boolean or a list of strings. */
export async function start({ binary }: IsolatedProgram): Promise<(...args: string[]) => unknown> {
  const { instance } = await WebAssembly.instantiate(binary as BufferSource);
  const { hostBegin, hostPut, hostTake, export0 } = instance.exports as HostExports;
  const putString = (text: string) =>
    [text.length, ...Array.from(text, (c) => c.charCodeAt(0))].forEach((n) => hostPut!(n));
  const takeString = () => String.fromCharCode(...Array.from({ length: hostTake!() }, () => hostTake!()));
  const takeValue = (): unknown => {
    const kind = hostTake!();
    if (kind === 7) return Array.from({ length: hostTake!() }, takeValue);
    return kind === 5 ? takeString() : kind === 3;
  };
  return (...args) => {
    hostBegin!();
    [7, args.length].forEach((n) => hostPut!(n));
    for (const arg of args) {
      hostPut!(5);
      putString(arg);
    }
    export0!();
    return hostTake!() === 1 ? takeValue() : `${takeString()}: ${takeString()}`;
  };
}
