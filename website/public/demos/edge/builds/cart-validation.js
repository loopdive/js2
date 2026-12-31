// examples/edge-workloads/shopify/cart-validation.js
var MAX_PER_PRODUCT = 20;
var PO_BOX = /\b(p\.?\s*o\.?\s*box|postfach|packstation)\b/i;
function quantities(lines) {
  const byProduct = /* @__PURE__ */ new Map();
  for (const { quantity, merchandise } of lines) {
    const { id, title } = merchandise.product;
    const known = byProduct.get(id);
    byProduct.set(id, { title, quantity: quantity + (known ? known.quantity : 0) });
  }
  return byProduct;
}
function run(input) {
  const { cart } = input;
  const errors = [];
  for (const { title, quantity } of quantities(cart.lines).values()) {
    if (quantity > MAX_PER_PRODUCT) {
      errors.push({ message: `At most ${MAX_PER_PRODUCT} of "${title}" per order`, target: "$.cart" });
    }
  }
  const hasBulky = cart.lines.some((line) => line.merchandise.product.isBulky);
  cart.deliveryGroups.forEach(({ deliveryAddress }, index) => {
    if (hasBulky && deliveryAddress && PO_BOX.test(deliveryAddress.address1 || "")) {
      errors.push({
        message: "Bulky items cannot be sent to a post office box",
        target: `$.cart.deliveryGroups[${index}].deliveryAddress.address1`,
      });
    }
  });
  return { operations: [{ validationAdd: { errors } }] };
}

// <stdin>
var answer = (text) => JSON.stringify(run(JSON.parse(text)), null, 2);
export { answer };
