import { match } from "./router.mjs";
import { schema } from "./schema.mjs";

function handle(path, body) {
  const id = match("POST", path);
  if (!id) return '404:{"error":"missing"}';
  let input;
  try {
    input = JSON.parse(body);
  } catch {
    return '400:{"error":"json"}';
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) return '422:{"error":"name"}';
  return "200:" + JSON.stringify({ id, name: parsed.data.name });
}

export function operation(i) {
  const path = (i >= 9000 ? "/missing/" : "/users/") + i;
  const body = i < 7000 ? '{"name":" Ada ' + i + ' "}' : i < 8500 ? '{"name":"x"}' : "{";
  return handle(path, body);
}
