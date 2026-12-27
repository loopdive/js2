// examples/edge-workloads/workers/http.js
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
function parseCookies(header = "") {
  const cookies = {};
  for (const pair of header.split(";")) {
    const at = pair.indexOf("=");
    if (at > 0) cookies[pair.slice(0, at).trim()] = pair.slice(at + 1).trim();
  }
  return cookies;
}

// examples/edge-workloads/workers/redirects.js
var MOVED = new Map(Array.from({ length: 1e3 }, (_, index) => [`/old/${index}`, `/new/${index * 7}`]));
var MOVED_PREFIXES = [
  { from: "/blog/", to: "/articles/" },
  { from: "/shop/", to: "/products/" },
];
var SECURITY = {
  "strict-transport-security": "max-age=63072000; includeSubDomains; preload",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "content-security-policy": ["default-src 'self'", "img-src *", "object-src 'none'"].join("; "),
};
function newPath(path) {
  const prefix = MOVED_PREFIXES.find(({ from }) => path.startsWith(from));
  return MOVED.get(path) ?? (prefix && prefix.to + path.slice(prefix.from.length));
}
function hash(text) {
  let value = 2166136261;
  for (let index = 0; index < text.length; index++) value = Math.imul(value ^ text.charCodeAt(index), 16777619);
  return value >>> 0;
}
function handle(request) {
  const { path } = parseUrl(request.url);
  const moved = newPath(path);
  if (moved) return { status: 301, headers: { ...SECURITY, location: moved }, body: "" };
  const known = parseCookies(request.headers.cookie).variant;
  const variant = known ?? (hash(request.headers["cf-connecting-ip"] ?? "") % 100 < 50 ? "control" : "test");
  const headers = { ...SECURITY, "x-origin-path": `/${variant}${path}` };
  if (!known) headers["set-cookie"] = `variant=${variant}; Path=/; Max-Age=86400; Secure`;
  return { status: 200, headers, body: "" };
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
