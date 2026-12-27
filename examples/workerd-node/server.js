// The same server runs under Node and as a WASI command.
import { createServer } from "node:http";

export const server = createServer(async (request, response) => {
  const { method, url } = request;
  if (method === "POST" && url === "/echo") {
    response.setHeader("content-type", "application/octet-stream");
    for await (const bytes of request) response.write(bytes);
    response.end();
    return;
  }
  response.setHeader("content-type", "application/json");
  if (method === "GET" && url === "/") {
    response.end(JSON.stringify({ message: "Hello from node:http ✓" }));
  } else {
    response.statusCode = 404;
    response.end(JSON.stringify({ method, url }));
  }
});

server.listen(Number(process.env.PORT ?? 8080), "127.0.0.1");
