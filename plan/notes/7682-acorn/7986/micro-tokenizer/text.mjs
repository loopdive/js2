// A fixed input of about 97,000 characters: names, numbers, commas, plus signs and parentheses.
let seed = 12345;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >>> 8;
const words = ["alpha", "beta", "gamma_ray", "d", "epsilon9", "Zeta", "eta_theta_iota", "k2"];
let out = "";
while (out.length < 97000) {
  const r = rnd() % 10;
  if (r < 4) out += words[rnd() % words.length];
  else if (r < 7) out += String(rnd() % 100000);
  else if (r === 7) out += ",";
  else if (r === 8) out += "+";
  else out += rnd() % 2 ? "(" : ")";
  out += rnd() % 3 ? " " : "\n\t";
}
export const TEXT = out;
