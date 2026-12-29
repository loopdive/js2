import { match } from "./router.mjs";
export function operation(i) {
  const path = "/users/" + i;
  switch (i % 5) {
    case 0:
      return match("DELETE", path);
    case 1:
      return match("GET", "/health");
    case 2:
      return match("POST", "/other/" + i);
    default:
      return match("POST", path);
  }
}
