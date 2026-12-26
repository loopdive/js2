// examples/edge-workloads/workers/http.js
var json = (status, value) => ({
  status,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(value),
});

// examples/edge-workloads/workers/sha256.js
var BLOCK = 64;
var PRIMES = [];
for (let candidate = 2; PRIMES.length < 64; candidate++) {
  if (PRIMES.every((prime) => candidate % prime !== 0)) PRIMES.push(candidate);
}
var fractions = (root, count) => Int32Array.from(PRIMES.slice(0, count), (prime) => (root(prime) % 1) * 2 ** 32);
var ROUNDS = fractions(Math.cbrt, 64);
var START = fractions(Math.sqrt, 8);
var rotate = (word, by) => (word >>> by) | (word << (32 - by));
function padded(bytes) {
  const blocks = new Uint8Array(Math.ceil((bytes.length + 9) / BLOCK) * BLOCK);
  blocks.set(bytes);
  blocks[bytes.length] = 128;
  const bits = bytes.length * 8;
  for (let index = 0; index < 4; index++) blocks[blocks.length - 1 - index] = bits >>> (8 * index);
  return blocks;
}
function compress(state, blocks, start, words) {
  for (let index = 0; index < 16; index++) {
    const at = start + 4 * index;
    words[index] = (blocks[at] << 24) | (blocks[at + 1] << 16) | (blocks[at + 2] << 8) | blocks[at + 3];
  }
  for (let index = 16; index < 64; index++) {
    const a2 = words[index - 15];
    const b2 = words[index - 2];
    const s0 = rotate(a2, 7) ^ rotate(a2, 18) ^ (a2 >>> 3);
    const s1 = rotate(b2, 17) ^ rotate(b2, 19) ^ (b2 >>> 10);
    words[index] = (words[index - 16] + s0 + words[index - 7] + s1) | 0;
  }
  let [a, b, c, d, e, f, g, h] = state;
  for (let index = 0; index < 64; index++) {
    const s1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
    const t1 = (h + s1 + ((e & f) ^ (~e & g)) + ROUNDS[index] + words[index]) | 0;
    const s0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
    const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g;
    g = f;
    f = e;
    e = (d + t1) | 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) | 0;
  }
  [a, b, c, d, e, f, g, h].forEach((word, index) => {
    state[index] += word;
  });
}
function sha256(bytes) {
  const state = START.slice();
  const words = new Int32Array(64);
  const blocks = padded(bytes);
  for (let start = 0; start < blocks.length; start += BLOCK) compress(state, blocks, start, words);
  return Uint8Array.from({ length: 32 }, (_, index) => state[index >> 2] >>> (24 - 8 * (index & 3)));
}
function joined(first, second) {
  const bytes = new Uint8Array(first.length + second.length);
  bytes.set(first);
  bytes.set(second, first.length);
  return bytes;
}
function hmacSha256(key, message) {
  const block = new Uint8Array(BLOCK);
  block.set(key.length > BLOCK ? sha256(key) : key);
  const inner = sha256(
    joined(
      block.map((byte) => byte ^ 54),
      message,
    ),
  );
  return sha256(
    joined(
      block.map((byte) => byte ^ 92),
      inner,
    ),
  );
}

// examples/edge-workloads/workers/session.js
var SECRET = "a secret of the example, never used anywhere";
var NOW = 1798e6;
var ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
var bytesOf = (text) => Uint8Array.from(text, (character) => character.charCodeAt(0));
function toBase64Url(bytes) {
  let text = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const group = (bytes[index] << 16) | ((bytes[index + 1] ?? 0) << 8) | (bytes[index + 2] ?? 0);
    const digits = Math.min(4, bytes.length - index + 1);
    for (let digit = 0; digit < digits; digit++) text += ALPHABET[(group >> (18 - 6 * digit)) & 63];
  }
  return text;
}
function fromBase64Url(text) {
  let result = "";
  let bits = 0;
  let count = 0;
  for (const character of text) {
    bits = ((bits << 6) | ALPHABET.indexOf(character)) & 65535;
    count += 6;
    if (count >= 8) {
      count -= 8;
      result += String.fromCharCode((bits >> count) & 255);
    }
  }
  return result;
}
function isSame(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return difference === 0;
}
var sign = (text) => toBase64Url(hmacSha256(bytesOf(SECRET), bytesOf(text)));
function claimsOf(token) {
  const [header, payload, signature] = token.split(".");
  if (!signature || !isSame(sign(`${header}.${payload}`), signature)) return void 0;
  const claims = JSON.parse(fromBase64Url(payload));
  return claims.exp > NOW ? claims : void 0;
}
function handle(request) {
  const [scheme, token = ""] = (request.headers.authorization ?? "").split(" ");
  const claims = scheme === "Bearer" ? claimsOf(token) : void 0;
  return claims ? json(200, { user: claims.sub, roles: claims.roles }) : json(401, { error: "sign in first" });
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
