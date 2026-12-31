import { schema } from "./schema.mjs";
export function operation(i) {
  const parsed = schema.safeParse({ name: i % 2 ? " Ada " + i + " " : "x" });
  if (parsed.success) return parsed.data.name;
  const issue = parsed.error.issues[0];
  return issue.code + "/" + issue.path[0];
}
