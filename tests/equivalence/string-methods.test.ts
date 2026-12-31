import { describe } from "vitest";
import { programsAgreeWithNode } from "../helpers/rows-in-one-module.js";

describe("String.prototype.trim / trimStart / trimEnd", () => {
  programsAgreeWithNode([
    [
      "trim removes whitespace from both ends",
      `
      export function test(): string {
        return "  hello  ".trim();
      }
      `,
    ],
    [
      "trimStart removes leading whitespace",
      `
      export function test(): string {
        return "  hello  ".trimStart();
      }
      `,
    ],
    [
      "trimEnd removes trailing whitespace",
      `
      export function test(): string {
        return "  hello  ".trimEnd();
      }
      `,
    ],
    [
      "trim on string with no whitespace",
      `
      export function test(): string {
        return "hello".trim();
      }
      `,
    ],
    [
      "trim on empty string",
      `
      export function test(): string {
        return "".trim();
      }
      `,
    ],
    [
      "trim with tabs and newlines",
      `
      export function test(): string {
        return "\\t\\nhello\\n\\t".trim();
      }
      `,
    ],
  ]);
});

describe("String.prototype.startsWith / endsWith", () => {
  programsAgreeWithNode([
    [
      "startsWith returns true when string starts with prefix",
      `
      export function test(): number {
        return "hello world".startsWith("hello") ? 1 : 0;
      }
      `,
    ],
    [
      "startsWith returns false when string does not start with prefix",
      `
      export function test(): number {
        return "hello world".startsWith("world") ? 1 : 0;
      }
      `,
    ],
    [
      "startsWith with empty string",
      `
      export function test(): number {
        return "hello".startsWith("") ? 1 : 0;
      }
      `,
    ],
    [
      "endsWith returns true when string ends with suffix",
      `
      export function test(): number {
        return "hello world".endsWith("world") ? 1 : 0;
      }
      `,
    ],
    [
      "endsWith returns false when string does not end with suffix",
      `
      export function test(): number {
        return "hello world".endsWith("hello") ? 1 : 0;
      }
      `,
    ],
    [
      "endsWith with empty string",
      `
      export function test(): number {
        return "hello".endsWith("") ? 1 : 0;
      }
      `,
    ],
  ]);
});

describe("String.prototype.padStart / padEnd", () => {
  programsAgreeWithNode([
    [
      "padStart pads to target length",
      `
      export function test(): string {
        return "5".padStart(3, "0");
      }
      `,
    ],
    [
      "padStart with no padding needed",
      `
      export function test(): string {
        return "hello".padStart(3, "0");
      }
      `,
    ],
    [
      "padStart with multi-char pad string",
      `
      export function test(): string {
        return "1".padStart(8, "ab");
      }
      `,
    ],
    [
      "padEnd pads to target length",
      `
      export function test(): string {
        return "5".padEnd(3, "0");
      }
      `,
    ],
    [
      "padEnd with no padding needed",
      `
      export function test(): string {
        return "hello".padEnd(3, "0");
      }
      `,
    ],
    [
      "padEnd with multi-char pad string",
      `
      export function test(): string {
        return "1".padEnd(8, "cd");
      }
      `,
    ],
  ]);
});

describe("String.prototype.repeat", () => {
  programsAgreeWithNode([
    [
      "repeat 3 times",
      `
      export function test(): string {
        return "ab".repeat(3);
      }
      `,
    ],
    [
      "repeat 0 times",
      `
      export function test(): string {
        return "hello".repeat(0);
      }
      `,
    ],
    [
      "repeat 1 time",
      `
      export function test(): string {
        return "xyz".repeat(1);
      }
      `,
    ],
  ]);
});

describe("String.prototype.toLowerCase / toUpperCase", () => {
  programsAgreeWithNode([
    [
      "toLowerCase",
      `
      export function test(): string {
        return "Hello World".toLowerCase();
      }
      `,
    ],
    [
      "toUpperCase",
      `
      export function test(): string {
        return "Hello World".toUpperCase();
      }
      `,
    ],
    [
      "toLowerCase on already lowercase",
      `
      export function test(): string {
        return "hello".toLowerCase();
      }
      `,
    ],
    [
      "toUpperCase on already uppercase",
      `
      export function test(): string {
        return "HELLO".toUpperCase();
      }
      `,
    ],
  ]);
});

describe("String.prototype.includes", () => {
  programsAgreeWithNode([
    [
      "includes returns true when substring is found",
      `
      export function test(): number {
        return "hello world".includes("world") ? 1 : 0;
      }
      `,
    ],
    [
      "includes returns false when substring is not found",
      `
      export function test(): number {
        return "hello world".includes("xyz") ? 1 : 0;
      }
      `,
    ],
  ]);
});

describe("String.prototype.replace / replaceAll", () => {
  programsAgreeWithNode([
    [
      "replace first occurrence",
      `
      export function test(): string {
        return "hello hello".replace("hello", "world");
      }
      `,
    ],
    [
      "replaceAll occurrences",
      `
      export function test(): string {
        return "hello hello hello".replaceAll("hello", "world");
      }
      `,
    ],
  ]);
});

describe("String.prototype.split", () => {
  programsAgreeWithNode([
    [
      "split by space",
      `
      export function test(): number {
        const parts = "a b c".split(" ");
        return parts.length;
      }
      `,
    ],
    [
      "split by comma",
      `
      export function test(): string {
        const parts = "x,y,z".split(",");
        return parts[1];
      }
      `,
    ],
  ]);
});

describe("String.prototype.charAt / charCodeAt / at", () => {
  programsAgreeWithNode([
    [
      "charAt returns character at index",
      `
      export function test(): string {
        return "hello".charAt(1);
      }
      `,
    ],
    [
      "charCodeAt returns char code",
      `
      export function test(): number {
        return "A".charCodeAt(0);
      }
      `,
    ],
    [
      "at with positive index",
      `
      export function test(): string {
        return "hello".at(1)!;
      }
      `,
    ],
    [
      "at with negative index",
      `
      export function test(): string {
        return "hello".at(-1)!;
      }
      `,
    ],
  ]);
});

describe("String.prototype.indexOf / lastIndexOf", () => {
  programsAgreeWithNode([
    [
      "indexOf finds first occurrence",
      `
      export function test(): number {
        return "hello world hello".indexOf("hello");
      }
      `,
    ],
    [
      "indexOf returns -1 when not found",
      `
      export function test(): number {
        return "hello".indexOf("xyz");
      }
      `,
    ],
    [
      "lastIndexOf finds last occurrence",
      `
      export function test(): number {
        return "hello world hello".lastIndexOf("hello");
      }
      `,
    ],
  ]);
});

describe("String.prototype.substring / slice", () => {
  programsAgreeWithNode([
    [
      "substring extracts portion",
      `
      export function test(): string {
        return "hello world".substring(6);
      }
      `,
    ],
    [
      "substring with start and end",
      `
      export function test(): string {
        return "hello world".substring(0, 5);
      }
      `,
    ],
    [
      "slice with negative index",
      `
      export function test(): string {
        return "hello world".slice(-5);
      }
      `,
    ],
    [
      "slice with start and end",
      `
      export function test(): string {
        return "hello world".slice(0, 5);
      }
      `,
    ],
  ]);
});
