// Checks a JSON Web Token (HS256) before a request goes on, as the examples "Auth with headers" and "Sign requests" do.
// SHA-256 is part of the program, so that the figures compare the engines and not their crypto libraries.
import { json } from "./http.js";
import { hmacSha256 } from "./sha256.js";

const SECRET = "a secret of the example, never used anywhere";
const NOW = 1_798_000_000;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const bytesOf = (text) => Uint8Array.from(text, (character) => character.charCodeAt(0));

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
    bits = ((bits << 6) | ALPHABET.indexOf(character)) & 0xffff;
    count += 6;
    if (count >= 8) {
      count -= 8;
      result += String.fromCharCode((bits >> count) & 255);
    }
  }
  return result;
}

/** Without an answer that comes sooner the sooner two texts differ. */
function isSame(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return difference === 0;
}

const sign = (text) => toBase64Url(hmacSha256(bytesOf(SECRET), bytesOf(text)));

/** What `token` says, or undefined where it was not signed here or has run out. */
function claimsOf(token) {
  const [header, payload, signature] = token.split(".");
  if (!signature || !isSame(sign(`${header}.${payload}`), signature)) return undefined;
  const claims = JSON.parse(fromBase64Url(payload));
  return claims.exp > NOW ? claims : undefined;
}

export function handle(request) {
  const [scheme, token = ""] = (request.headers.authorization ?? "").split(" ");
  const claims = scheme === "Bearer" ? claimsOf(token) : undefined;
  return claims ? json(200, { user: claims.sub, roles: claims.roles }) : json(401, { error: "sign in first" });
}
