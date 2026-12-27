// examples/edge-workloads/shopify/volume-discount.js
var TIERS = [
  { quantity: 10, percent: 15 },
  { quantity: 5, percent: 10 },
  { quantity: 3, percent: 5 },
];
var ORDER_THRESHOLD = 200;
var ORDER_PERCENT = 5;
var percentage = (value) => ({ percentage: { value } });
function lineCandidate(line) {
  if (line.merchandise.__typename !== "ProductVariant" || line.merchandise.product.isGiftCard) return void 0;
  const tier = TIERS.find(({ quantity }) => line.quantity >= quantity);
  return (
    tier && {
      message: `${tier.percent}% off for ${tier.quantity} or more`,
      targets: [{ cartLine: { id: line.id } }],
      value: percentage(tier.percent),
    }
  );
}
function run(input) {
  const { lines } = input.cart;
  const classes = input.discount.discountClasses;
  const operations = [];
  if (classes.includes("PRODUCT")) {
    const candidates = lines.map(lineCandidate).filter((candidate) => candidate !== void 0);
    if (candidates.length > 0) operations.push({ productDiscountsAdd: { candidates, selectionStrategy: "ALL" } });
  }
  const subtotal = lines.reduce((sum, line) => sum + Number(line.cost.subtotalAmount.amount), 0);
  if (classes.includes("ORDER") && subtotal >= ORDER_THRESHOLD) {
    const candidate = {
      message: `${ORDER_PERCENT}% off orders over ${ORDER_THRESHOLD}`,
      targets: [{ orderSubtotal: { excludedCartLineIds: [] } }],
      value: percentage(ORDER_PERCENT),
    };
    operations.push({ orderDiscountsAdd: { candidates: [candidate], selectionStrategy: "FIRST" } });
  }
  return { operations };
}

// <stdin>
var answer = (text) => JSON.stringify(run(JSON.parse(text)), null, 2);
export { answer };
