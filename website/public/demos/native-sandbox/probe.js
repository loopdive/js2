import { readFileSync, writeFileSync } from "node:fs";

console.log("2 + 3 =", 2 + 3);
console.log("DEMO_KEY", process.env.DEMO_KEY || "hidden");

try {
  console.log("read", readFileSync("input.txt", "utf8"));
} catch {
  console.log("read denied");
}

try {
  writeFileSync("output.txt", "hello from js2");
  console.log("write succeeded");
} catch {
  console.log("write denied");
}
