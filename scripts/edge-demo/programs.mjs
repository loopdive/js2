// The programs of the page /demos/edge/, with texts to send them. `code` makes an `answer(text)` of each.
import { cart } from "../../examples/edge-workloads/shopify/inputs.js";
import { REQUESTS } from "../../examples/edge-workloads/workers/requests.js";

const httpText = ({ method, url, headers, body }) => {
  const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}\n`);
  return `${method} ${new URL(url).pathname}${new URL(url).search} HTTP/1.1\n${lines.join("")}\n${body}`;
};

const worker = (id, title, about, ...names) => ({
  id,
  title,
  about,
  kind: "Cloudflare Workers",
  source: `examples/edge-workloads/workers/${id}.js`,
  code: `import { handle } from "../../examples/edge-workloads/workers/${id}.js";
import { answerOf } from "./http-text.js";
export const answer = answerOf(handle);`,
  inputs: names.map((name, index) => ({ name, text: httpText(REQUESTS[id][index]) })),
});

const small = cart(4);
const shopify = (id, title, about) => ({
  id,
  title,
  about,
  kind: "Shopify Functions",
  source: `examples/edge-workloads/shopify/${id}.js`,
  code: `import { run } from "../../examples/edge-workloads/shopify/${id}.js";
export const answer = (text) => JSON.stringify(run(JSON.parse(text)), null, 2);`,
  inputs: [
    { name: "4 lines", text: JSON.stringify(small, null, 2) },
    { name: "50 lines", text: JSON.stringify(cart(50), null, 2) },
  ],
});

const send = (first, body = "") =>
  `${first} HTTP/1.1\nHost: shop.example\n${body && `Content-Length: ${new TextEncoder().encode(body).length}\n`}\n${body}`;

export const PROGRAMS = [
  {
    id: "server",
    title: "HTTP server",
    about: "A server on node:http. The module reads the bytes of HTTP itself and answers with bytes.",
    kind: "Node",
    source: "examples/http-server/server.cjs",
    code: `export { answer, take } from "./server.js";`,
    globals: ["buffer.js"],
    inputs: [
      { name: "Products", text: send("GET /products") },
      { name: "Add a product", text: send("POST /products", '{"name":"Wool hat","cents":2490}') },
      { name: "Events over time", text: send("GET /events") },
      { name: "Not found", text: send("GET /nowhere") },
      { name: "Broken HTTP", text: "GET / HTTP/1.1\nno colon here\n\n" },
    ],
  },
  worker(
    "api",
    "JSON API",
    "Routes, filters and sorts 200 products, and checks a posted order.",
    "Filter and sort",
    "One product",
    "Order",
    "Wrong order",
    "Broken JSON",
    "Not found",
  ),
  worker(
    "session",
    "Signed session",
    "Checks a JSON Web Token (HMAC-SHA-256, written in JavaScript).",
    "Valid token",
    "Forged token",
    "No token",
  ),
  worker("page", "Page of a shop", "Renders HTML with 40 products. The body is the data.", "40 products"),
  worker(
    "redirects",
    "Redirects and A/B test",
    "1,000 moved paths, two variants of a page, security headers.",
    "Moved path",
    "Moved folder",
    "New visitor",
    "Known visitor",
  ),
  shopify("volume-discount", "Volume discount", "A discount that grows with the quantity of a line."),
  shopify("cart-validation", "Cart validation", "Refuses P.O. boxes for bulky items and too many of one product."),
];
