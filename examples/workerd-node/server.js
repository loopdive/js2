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
  if (method === "GET" && url === "/headers") {
    const tag = '"demo-v1"';
    response.setHeader("etag", tag);
    response.setHeader("cache-control", "private, no-cache");
    const id = request.headers["x-request-id"];
    if (id) response.setHeader("x-request-id", id);
    if (request.headers["if-none-match"] === tag) {
      response.statusCode = 304;
      response.end();
      return;
    }
    response.setHeader("set-cookie", ["a=1; Path=/; HttpOnly", "b=2; Path=/; SameSite=Lax"]);
    response.setHeader("content-type", "text/plain");
    response.end("ok");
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
