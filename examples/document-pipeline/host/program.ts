// A compiled module as a function. Every call gets an instance of its own, so nothing of one document reaches the next.
// Not `wrapExports` of "@loopdive/js2/runtime", which brings the whole compiler with it (#8919).
import { splitValueBridge } from "../../../src/runtime/value-bridge.ts";
import type { Answer, Call } from "./modules.ts";
import type { Message, Reply } from "./pipeline.ts";

/** Refuses a module that wants anything from its host: without imports there is nothing it could reach. */
export async function openModule(bytes: BufferSource): Promise<WebAssembly.Module> {
  const module = await WebAssembly.compile(bytes);
  const [wanted] = WebAssembly.Module.imports(module);
  if (wanted) throw new Error(`the module wants ${wanted.module}.${wanted.name} from its host`);
  return module;
}

export function callModule(module: WebAssembly.Module, message: Message): Reply {
  const { handle } = splitValueBridge(new WebAssembly.Instance(module, {}).exports, true).wrapped as {
    handle: (message: Message) => Reply;
  };
  return handle(message);
}

/** What the thread does with a call; each module's file is read and compiled once. */
export function answerCalls(read: (file: string) => Promise<BufferSource>): (call: Call) => Promise<Answer> {
  const opened = new Map<string, Promise<WebAssembly.Module>>();
  return async ({ file, message }) => {
    try {
      if (!opened.has(file)) opened.set(file, read(file).then(openModule));
      return { reply: JSON.stringify(callModule(await opened.get(file)!, message)) };
    } catch (error) {
      return { error: String(error) };
    }
  };
}
