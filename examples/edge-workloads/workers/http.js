// What the workloads share. A request is `{ method, url, headers, body }`, a response `{ status, headers, body }`.

export const json = (status, value) => ({
  status,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(value),
});

const decode = (text) => decodeURIComponent(text.replaceAll("+", " "));

/** The path and the query of `url`; of a name given twice the last one counts. */
export function parseUrl(url) {
  const [, path, search = ""] = /^https?:\/\/[^/?]+([^?#]*)(?:\?([^#]*))?/.exec(url);
  const query = {};
  for (const pair of search.split("&")) {
    const [name, ...value] = pair.split("=");
    if (name) query[decode(name)] = decode(value.join("="));
  }
  return { path: path || "/", query };
}

export function parseCookies(header = "") {
  const cookies = {};
  for (const pair of header.split(";")) {
    const at = pair.indexOf("=");
    if (at > 0) cookies[pair.slice(0, at).trim()] = pair.slice(at + 1).trim();
  }
  return cookies;
}
