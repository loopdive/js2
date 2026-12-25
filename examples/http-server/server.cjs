// An HTTP server as one writes it for Node. `node server.cjs` runs it; compiled with js2wasm it is the same file.
"use strict";
const http = require("node:http");

const products = new Map([
  [1, { id: 1, name: "Trail shoes", cents: 8900 }],
  [2, { id: 2, name: "Rain jacket", cents: 12900 }],
]);

function sendJson(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  response.end(body);
}

/** Collects the body of `request`, up to `limit` bytes. */
function readBody(request, limit, done) {
  const chunks = [];
  let size = 0;
  request.on("data", (chunk) => {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk);
  });
  request.on("end", () => (size > limit ? done(new Error("too large")) : done(null, Buffer.concat(chunks).toString())));
}

function addProduct(request, response) {
  readBody(request, 10_000, (error, body) => {
    if (error) return sendJson(response, 413, { error: error.message });
    let product;
    try {
      product = JSON.parse(body);
    } catch {
      return sendJson(response, 400, { error: "the body is no JSON" });
    }
    const added = { id: products.size + 1, name: String(product.name), cents: Number(product.cents) };
    products.set(added.id, added);
    sendJson(response, 201, added);
  });
}

/** Three events with a pause between them, sent as they come. */
function streamEvents(response) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  let count = 0;
  const timer = setInterval(() => {
    response.write(`data: event ${++count}\n\n`);
    if (count < 3) return;
    clearInterval(timer);
    response.end();
  }, 20);
}

const server = http.createServer((request, response) => {
  const { method, url } = request;
  if (method === "GET" && url === "/") {
    response.setHeader("content-type", "text/plain; charset=utf-8");
    response.end("Hello from node:http ✓\n");
  } else if (method === "GET" && url === "/products") sendJson(response, 200, [...products.values()]);
  else if (method === "POST" && url === "/products") addProduct(request, response);
  else if (method === "GET" && url === "/events") streamEvents(response);
  else sendJson(response, 404, { error: `nothing at ${url}` });
});

server.listen(Number(process.env.PORT) || 8080, () => console.log(`listening on port ${server.address().port}`));

module.exports = server;
