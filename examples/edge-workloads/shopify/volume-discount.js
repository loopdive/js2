// cart.lines.discounts.generate.run: a discount that grows with the quantity of a line, and one on the whole order.
const TIERS = [
  { quantity: 10, percent: 15 },
  { quantity: 5, percent: 10 },
  { quantity: 3, percent: 5 },
];
const ORDER_THRESHOLD = 200;
const ORDER_PERCENT = 5;

const percentage = (value) => ({ percentage: { value } });

/** The best tier that `line` reaches, as a candidate, or undefined. */
function lineCandidate(line) {
  if (line.merchandise.__typename !== "ProductVariant" || line.merchandise.product.isGiftCard) return undefined;
  const tier = TIERS.find(({ quantity }) => line.quantity >= quantity);
  return (
    tier && {
      message: `${tier.percent}% off for ${tier.quantity} or more`,
      targets: [{ cartLine: { id: line.id } }],
      value: percentage(tier.percent),
    }
  );
}

export function run(input) {
  const { lines } = input.cart;
  const classes = input.discount.discountClasses;
  const operations = [];
  if (classes.includes("PRODUCT")) {
    const candidates = lines.map(lineCandidate).filter((candidate) => candidate !== undefined);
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
