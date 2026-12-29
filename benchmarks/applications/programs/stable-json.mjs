import stringify from "fast-json-stable-stringify";
export function operation(i) {
  return stringify({ user: { name: "Zoë", id: i }, tags: ["js", "雪"], active: true });
}
