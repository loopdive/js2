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
export const isolate = (
  files: Record<string, string>,
  boxOf?: IsolateOptions["boxOf"],
  optimize?: IsolateOptions["optimize"],
): Promise<IsolatedProgram> => compileIsolated(files, "app.js", { compile, boxOf, optimize });

type HostExports = Record<string, (value?: number) => number>;

/** Calls the first export of the entry with strings. The answer is a string, a boolean or a list of strings. */
export async function start({ binary }: IsolatedProgram): Promise<(...args: string[]) => unknown> {
  const { instance } = await WebAssembly.instantiate(binary as BufferSource);
  const { hostBegin, hostPut, hostEnd, hostTake, export0 } = instance.exports as Record<
    string,
    (value?: number) => number
  >;
  const send = (message: (string | number)[]) => {
    const parts = message.flatMap((part) =>
      typeof part === "string" ? [part.length, ...Array.from(part, (c) => c.charCodeAt(0))] : [-1, part],
    );
    hostBegin!();
    [message.length, ...parts].forEach((part) => hostPut!(part));
    hostEnd!();
  };
  const receive = () =>
    Array.from({ length: hostTake!() }, () => {
      const size = hostTake!();
      return size === -1 ? hostTake!() : String.fromCharCode(...Array.from({ length: size }, () => hostTake!()));
    });
  const decode = (message: (string | number)[]): unknown => {
    const kind = message.shift();
    if (kind === 7) return Array.from({ length: Number(message.shift()) }, () => decode(message));
    return kind === 5 ? message.shift() : kind === 3;
  };
  return (...args) => {
    send([7, args.length, ...args.flatMap((arg) => [5, arg])]);
    export0!();
    const [succeeded, ...answer] = receive();
    return succeeded === 1 ? decode(answer) : answer.join(": ");
  };
}
