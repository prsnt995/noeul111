import { FIRST_CODE } from '../src/utils/firstOrder.js';

// Open orders reserve eligibility. Canceled and expired unpaid attempts can retry.
export async function canUseFirstOrder(db, userId) {
  if (!userId) return false;
  const { data, error } = await db
    .from('orders')
    .select('id')
    .eq('user_id', userId)
    .or('status.not.in.(expired,canceled),paid_at.not.is.null')
    .limit(1);
  if (error) throw error;
  return data?.length === 0;
}

export function firstOrderClaimGuard(database) {
  return async (req, res, next) => {
    if (
      String(req.body?.code || '')
        .toUpperCase()
        .trim() !== FIRST_CODE
    )
      return next();
    try {
      if (await canUseFirstOrder(database(), req.locals.session.user_id)) return next();
      return res.status(409).json({ success: false, code: 'FIRST_ORDER_ONLY' });
    } catch {
      return res.status(503).json({ success: false, code: 'COUPONS_UNAVAILABLE' });
    }
  };
}
