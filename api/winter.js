import { WINTER_KEY, WINTER_SLOTS, bannerValue } from '../src/utils/winter.js';

import { FIRST_CODE, isFirstCoupon } from '../src/utils/firstOrder.js';
import { canUseFirstOrder } from './firstOrder.js';
export async function currentCampaign(db) {
  const { data, error } = await db
    .from('coupons')
    .select(
      'code,amount,discount_type,minimum,max_discount,used,reserved,limit_count,starts_at,ends_at',
    )
    .eq('code', FIRST_CODE)
    .maybeSingle();
  if (error) throw error;
  return isFirstCoupon(data) &&
    Date.parse(data.starts_at) <= Date.now() &&
    Date.now() < Date.parse(data.ends_at) &&
    data.used + (data.reserved || 0) < data.limit_count
    ? { firstOrder: true, ends_at: data.ends_at, remaining: Date.parse(data.ends_at) - Date.now() }
    : null;
}
export function cleanBanner(value) {
  return bannerValue(value, process.env.SUPABASE_URL, process.env.MEDIA_BUCKET || 'product-media');
}
export function registerWinter(app, database, session) {
  app.get('/api/v1/winter', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const db = database();
      const [campaign, photos] = await Promise.all([
        currentCampaign(db),
        db
          .from('content')
          .select('key,value')
          .in(
            'key',
            WINTER_SLOTS.map((slot) => WINTER_KEY + slot),
          )
          .eq('published', true),
      ]);
      if (photos.error) throw photos.error;
      const banners = {};
      for (const row of photos.data || []) {
        const value = cleanBanner(row.value);
        if (value) banners[row.key.slice(WINTER_KEY.length)] = value;
      }
      const viewer = campaign && (await session(req, res, false));
      if (viewer) campaign.eligible = await canUseFirstOrder(db, viewer.user_id);
      res.json({ success: true, data: { campaign, banners } });
    } catch {
      res.status(503).json({ success: false, code: 'WINTER_UNAVAILABLE' });
    }
  });
}
