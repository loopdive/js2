// A small JSON API: a router with parameters, a query, and checks of what a client sends.
import { json, parseUrl } from "./http.js";

const PRODUCTS = Array.from({ length: 200 }, (_, index) => ({
  id: index + 1,
  name: `Product ${index + 1}`,
  category: ["shoes", "shirts", "bags", "hats"][index % 4],
  price: 500 + ((index * 737) % 9000),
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

/** What is wrong with `order`, by the place in it. */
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

const ROUTES = [
  ["GET", "/products", listProducts],
  ["GET", "/products/:id", getProduct],
  ["POST", "/orders", createOrder],
].map(([method, path, handler]) => ({ method, parts: path.split("/"), handler }));

/** The parameters of the route `parts` in `path`, or undefined where it is another path. */
function match(parts, path) {
  if (parts.length !== path.length) return undefined;
  const params = {};
  for (let index = 0; index < parts.length; index++) {
    if (parts[index].startsWith(":")) params[parts[index].slice(1)] = decodeURIComponent(path[index]);
    else if (parts[index] !== path[index]) return undefined;
  }
  return params;
}

export function handle(request) {
  const { path, query } = parseUrl(request.url);
  const segments = path.split("/");
  for (const { method, parts, handler } of ROUTES) {
    const params = method === request.method ? match(parts, segments) : undefined;
    if (params) return handler({ request, params, query });
  }
  return json(404, { error: `no route for ${request.method} ${path}` });
}
