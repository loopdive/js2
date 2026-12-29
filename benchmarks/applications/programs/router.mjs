import { Hono } from "hono";

const app = new Hono();
export function user() {
  return "user";
}
app.post("/users/:id", user);
app.get("/health", () => "health");

export function match(method, path) {
  const [hits, params] = app.router.match(method, path);
  if (!hits.length) return "";
  const [[handler], keys] = hits[0];
  if (handler !== user) return handler();
  return params ? params[keys.id] : keys.id;
}
