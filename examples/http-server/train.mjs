// Uses the server as its clients would, while js2 counts what runs:
//   npx tsx src/cli.ts examples/http-server/server.cjs --native --train examples/http-server/train.mjs -o out
import { spawn } from "node:child_process";
import { once } from "node:events";
import { Agent, request } from "node:http";
import { createServer } from "node:net";

const CONNECTIONS = 16;
const ROUNDS = 400;

/** Gives `program` a listening socket as descriptor 3, as `systemd-socket-activate` does, and answers it and the port. */
async function start(program) {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  const server = spawn(program, { stdio: ["ignore", "ignore", "inherit", listener._handle.fd] });
  await once(server, "spawn");
  // The program has the socket itself now.
  listener.close();
  return { server, port };
}

function send(options, body) {
  return new Promise((done, fail) => {
    const asked = request(options, (response) => {
      const { statusCode } = response.resume();
      if (statusCode >= 400) fail(new Error(`${options.method} ${options.path} answered ${statusCode}`));
      response.on("end", done);
    });
    asked.on("error", fail).end(body);
  });
}

export default async function train(program) {
  const { server, port } = await start(program);
  const ended = once(server, "exit");
  const agent = new Agent({ keepAlive: true, maxSockets: CONNECTIONS });
  const to = (path, method = "GET") => ({ agent, host: "127.0.0.1", port, path, method });
  const client = async () => {
    for (let round = 0; round < ROUNDS; round++) {
      await send(to("/products"));
      if (round % 4 === 0) await send(to("/"));
      if (round % 100 === 0) await send(to("/products", "POST"), JSON.stringify({ name: "Hat", cents: 990 }));
    }
  };
  try {
    await Promise.all(Array.from({ length: CONNECTIONS }, client));
  } finally {
    agent.destroy();
    server.kill("SIGTERM");
    await ended;
  }
}
