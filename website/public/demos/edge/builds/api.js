// examples/edge-workloads/workers/http.js
var json = (status, value) => ({
  status,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(value),
});
var decode = (text) => decodeURIComponent(text.replaceAll("+", " "));
function parseUrl(url) {
  const [, path, search = ""] = /^https?:\/\/[^/?]+([^?#]*)(?:\?([^#]*))?/.exec(url);
  const query = {};
  for (const pair of search.split("&")) {
    const [name, ...value] = pair.split("=");
    if (name) query[decode(name)] = decode(value.join("="));
  }
  return { path: path || "/", query };
}

// examples/edge-workloads/workers/api.js
var PRODUCTS = Array.from({ length: 200 }, (_, index) => ({
  id: index + 1,
  name: `Product ${index + 1}`,
  category: ["shoes", "shirts", "bags", "hats"][index % 4],
  price: 500 + ((index * 737) % 9e3),
}));
function listProducts({ query }) {
  const page = Math.max(1, Number(query.page) || 1);
  const size = Math.min(50, Number(query.size) || 20);
  const found = PRODUCTS.filter(({ category }) => !query.category || category === query.category);
  if (query.sort === "price") found.sort((a, b) => a.price - b.price || a.id - b.id);
  return json(200, { total: found.length, page, items: found.slice((page - 1) * size, page * size) });
}
function getProduct({ params }) {
  const product = PRODUCTS.find(({ id }) => id === Number(params.id));
  return product ? json(200, product) : json(404, { error: `no product ${params.id}` });
}
function problemsOf(order) {
  const problems = [];
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(order.email ?? "")) problems.push({ path: "email", problem: "no address" });
  if (!Array.isArray(order.lines) || order.lines.length === 0)
    return [...problems, { path: "lines", problem: "empty" }];
  order.lines.forEach(({ id, quantity }, index) => {
    if (!PRODUCTS.some((product) => product.id === id))
      problems.push({ path: `lines.${index}.id`, problem: "unknown" });
    if (!Number.isInteger(quantity) || quantity < 1)
      problems.push({ path: `lines.${index}.quantity`, problem: "not a count" });
  });
  return problems;
}
function createOrder({ request }) {
  let order;
  try {
    order = JSON.parse(request.body);
  } catch {
    return json(400, { error: "the body is no JSON" });
  }
  const problems = problemsOf(order);
  if (problems.length > 0) return json(422, { problems });
  const total = order.lines.reduce((sum, { id, quantity }) => sum + PRODUCTS[id - 1].price * quantity, 0);
  return json(201, { email: order.email.toLowerCase(), total });
}
var ROUTES = [
  ["GET", "/products", listProducts],
  ["GET", "/products/:id", getProduct],
  ["POST", "/orders", createOrder],
].map(([method, path, handler]) => ({ method, parts: path.split("/"), handler }));
function match(parts, path) {
  if (parts.length !== path.length) return void 0;
  const params = {};
  for (let index = 0; index < parts.length; index++) {
    if (parts[index].startsWith(":")) params[parts[index].slice(1)] = decodeURIComponent(path[index]);
    else if (parts[index] !== path[index]) return void 0;
  }
  return params;
}
function handle(request) {
  const { path, query } = parseUrl(request.url);
  const segments = path.split("/");
  for (const { method, parts, handler } of ROUTES) {
    const params = method === request.method ? match(parts, segments) : void 0;
    if (params) return handler({ request, params, query });
  }
  return json(404, { error: `no route for ${request.method} ${path}` });
}

// scripts/edge-demo/http-text.js
var HOST = "https://shop.example";
var answerOf = (handle2) => (text) => {
  const end = text.indexOf("\n\n");
  const [first, ...lines] = (end < 0 ? text.trimEnd() : text.slice(0, end)).split("\n");
  const [method, path] = first.split(" ");
  const headers = {};
  for (const line of lines) {
    const colon = line.indexOf(":");
    headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
  }
  const answer2 = handle2({ method, url: HOST + path, headers, body: end < 0 ? "" : text.slice(end + 2) });
  const head = Object.entries(answer2.headers).map(
    ([name, value]) => `${name}: ${value}
`,
  );
  return `HTTP/1.1 ${answer2.status}
${head.join("")}
${answer2.body}`;
};

// <stdin>
var answer = answerOf(handle);
export { answer };
