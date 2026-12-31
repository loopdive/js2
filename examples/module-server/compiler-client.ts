/** Asks the server of server.ts to compile. `send` is a fetch that reaches it. */
import type { Build, Compiled } from "./compile.ts";
import type { Program } from "./program.ts";

export async function compileRemotely(
  send: (path: string, init?: RequestInit) => Promise<Response>,
  program: Program,
  key: string,
  build: Build,
): Promise<Compiled> {
  const path = `/${key}/${build}`;
  const ask = async (asked: string, init?: RequestInit) => {
    const response = await send(asked, init);
    if (!response.ok) throw new Error((await response.text()) || `The compiler answered ${response.status}`);
    return response;
  };
  await ask(path, { method: "POST", body: JSON.stringify(program) });
  let answer = await ask(path);
  while (answer.status === 202) answer = await ask(path);
  const exports = (await answer.json()) as string[];
  return { exports, binary: new Uint8Array(await (await ask(`${path}.wasm`)).arrayBuffer()) };
}
