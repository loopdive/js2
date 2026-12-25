// The requests that the benchmark and the test send, by workload.
const HOST = "https://shop.example";
const request = (method, path, headers = {}, body = "") => ({ method, url: HOST + path, headers, body });

const PRODUCTS = Array.from({ length: 40 }, (_, index) => ({
  slug: `product-${index}`,
  name: `Shoes & "more" <${index}>`,
  cents: 1999 + 731 * index,
  oldCents: index % 3 === 0 ? 2999 + 731 * index : 0,
  tags: ["new", "vegan", "sale"].slice(0, 1 + (index % 3)),
}));
const order = (lines) => JSON.stringify({ email: "Ada@Example.org", lines });

// Signed with the secret of `session.js`; it runs out in 2027.
const TOKEN =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyLTE4MTUiLCJyb2xlcyI6WyJjdXN0b21lciIsInJldmlld2VyIl0sImV4cCI6MTgzMDAwMDAwMH0.r0R26OKgP-U1qISDYM01pFGsbBNvV468Id8c2kHCv7g";

export const REQUESTS = {
  api: [
    request("GET", "/products?category=bags&sort=price&page=2&size=10"),
    request("GET", "/products/42"),
    request("POST", "/orders", {}, order(Array.from({ length: 10 }, (_, id) => ({ id: id + 1, quantity: 2 })))),
    request("POST", "/orders", {}, order([{ id: 0, quantity: 0.5 }])),
    request("POST", "/orders", {}, "{"),
    request("GET", "/nowhere"),
  ],
  session: [
    request("GET", "/me", { authorization: `Bearer ${TOKEN}` }),
    request("GET", "/me", { authorization: `Bearer ${TOKEN.slice(0, -1)}A` }),
    request("GET", "/me"),
  ],
  page: [request("POST", "/", {}, JSON.stringify({ title: "Shoes & more", products: PRODUCTS }))],
  redirects: [
    request("GET", "/old/512?utm=1"),
    request("GET", "/blog/2026/hello"),
    request("GET", "/", { "cf-connecting-ip": "203.0.113.7" }),
    request("GET", "/about", { cookie: "theme=dark; variant=test", "cf-connecting-ip": "203.0.113.7" }),
  ],
};
