// What runs in front of a site: moved paths, two variants of a page (A/B test), and headers for security.
import { parseCookies, parseUrl } from "./http.js";

const MOVED = new Map(Array.from({ length: 1000 }, (_, index) => [`/old/${index}`, `/new/${index * 7}`]));
const MOVED_PREFIXES = [
  { from: "/blog/", to: "/articles/" },
  { from: "/shop/", to: "/products/" },
];
const SECURITY = {
  "strict-transport-security": "max-age=63072000; includeSubDomains; preload",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "content-security-policy": ["default-src 'self'", "img-src *", "object-src 'none'"].join("; "),
};

function newPath(path) {
  const prefix = MOVED_PREFIXES.find(({ from }) => path.startsWith(from));
  return MOVED.get(path) ?? (prefix && prefix.to + path.slice(prefix.from.length));
}

/** FNV-1a: the same visitor gets the same variant, without a store. */
function hash(text) {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) value = Math.imul(value ^ text.charCodeAt(index), 0x01000193);
  return value >>> 0;
}

export function handle(request) {
  const { path } = parseUrl(request.url);
  const moved = newPath(path);
  if (moved) return { status: 301, headers: { ...SECURITY, location: moved }, body: "" };
  const known = parseCookies(request.headers.cookie).variant;
  const variant = known ?? (hash(request.headers["cf-connecting-ip"] ?? "") % 100 < 50 ? "control" : "test");
  const headers = { ...SECURITY, "x-origin-path": `/${variant}${path}` };
  if (!known) headers["set-cookie"] = `variant=${variant}; Path=/; Max-Age=86400; Secure`;
  return { status: 200, headers, body: "" };
}
