import { useEffect, useState } from 'react';
import { api } from '../utils/api.js';

// Use server time for the offer window even on devices with a mis-set clock.
export function useWinter(userId) {
  const [winter, setWinter] = useState({ banners: {}, campaign: null, loaded: false });
  useEffect(() => {
    let cancelled = false,
      expiry,
      request = 0;
    async function refresh() {
      if (document.hidden) return;
      const seq = ++request;
      try {
        const res = await api.get('/winter', { cache: 'no-store' });
        if (cancelled || seq !== request || !res?.success) return;
        clearTimeout(expiry);
        const { campaign, banners } = res.data;
        setWinter({ campaign, banners, loaded: true });
        if (campaign)
          expiry = setTimeout(
            () => setWinter((prev) => ({ ...prev, campaign: null })),
            Math.min(2147483647, Math.max(0, campaign.remaining)),
          );
      } catch {
        /* Keep the last good images and the original expiry timer. */
      }
    }
    refresh();
    const timer = setInterval(refresh, 120000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('noeul-banner-saved', refresh);
    return () => {
      cancelled = true;
      clearTimeout(expiry);
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('noeul-banner-saved', refresh);
    };
  }, [userId]);
  return winter;
}
