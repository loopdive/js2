// The system for `out/server.wasm`: `node examples/http-server/out/host.mjs [port] [module]`. It moves bytes between TCP
// connections and the program and tells it the time. HTTP is the program's own.
import { readFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
// Not `wrapExports` of "@loopdive/js2/runtime", which brings the whole compiler with it (#8919).
import { splitValueBridge } from "../../src/runtime/value-bridge.ts";

interface Program {
  advance(time: number): number;
  open(id: number): void;
  write(id: number, bytes: string): void;
  end(id: number): void;
  read(id: number): string;
  isClosed(id: number): boolean;
  forget(id: number): void;
}

const module = new WebAssembly.Module(readFileSync(process.argv[3] ?? new URL("server.wasm", import.meta.url)));
// `new Date()` asks the host for the time.
const imports = { env: { __date_now: Date.now } };
const program = splitValueBridge(new WebAssembly.Instance(module, imports).exports, true).wrapped as unknown as Program;

const sockets = new Map<number, Socket>();
let timer: NodeJS.Timeout | undefined;

/** Lets the program run until it waits, and passes on what it has sent. */
function run(): void {
  clearTimeout(timer);
  const wait = program.advance(Date.now());
  for (const [id, socket] of sockets) {
    const bytes = program.read(id);
    if (bytes !== "") socket.write(bytes, "latin1");
    if (!program.isClosed(id)) continue;
    socket.end();
    sockets.delete(id);
    program.forget(id);
  }
  if (wait >= 0) timer = setTimeout(run, wait);
}

run();
let connections = 0;
createServer({ allowHalfOpen: true }, (socket) => {
  const id = ++connections;
  const tell = (change: () => void): void => {
    if (!sockets.has(id)) return;
    change();
    run();
  };
  sockets.set(id, socket);
  tell(() => program.open(id));
  socket.on("data", (chunk) => tell(() => program.write(id, chunk.toString("latin1"))));
  socket.on("end", () => tell(() => program.end(id)));
  socket.on("error", () => tell(() => program.end(id)));
}).listen(Number(process.argv[2]) || 8080, () => console.log("ready"));
