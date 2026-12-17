export function checkoutRewards(net, balance, redeem) {
  // Orders must have a positive amount. Shipping does not earn points.
  const used = redeem ? Math.min(balance, Math.max(0, net - 1)) : 0;
  return { points_used: used, points_earned: net - used >= 50000 ? 900 : 0 };
}
