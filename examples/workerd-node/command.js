import { server } from "./server.js";

// A WASI command can return once no server is listening. Give the same
// server another connection each time the host calls back.
server.on("request", () => server.close());

export function serve() {
  server.listen(8080);
}
