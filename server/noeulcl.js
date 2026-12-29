import {createHash, timingSafeEqual} from 'node:crypto';

const connectPath = '/api/v1/admin/noeulcl';
const storageKey = 'integration.noeulcl.orders.v1';
const validDigest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const secure = res => res.set('Cache-Control', 'private, no-store');
const unavailable = res => res.status(403).json({code:'NOEULCL_DENIED'});
const duration = 90 * 86400000;

// The only request accepted here is a short-lived, authenticated invitation
// issued by NoeulCL. No admin cookie, password or order is sent for verification.
export async function resolveInvite(ticket) {
  if (typeof ticket !== 'string' || !/^[A-Za-z0-9_-]{80,1500}$/.test(ticket)) throw Error('invalid invite');
  const response = await fetch('https://www.noeulcl.com/api/noeul-pair', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ticket}),
    redirect:'error', cache:'no-store', signal:globalThis.AbortSignal.timeout(8000)
  });
  if (!response.ok) throw Error('invalid invite');
  const {email, digest, expires} = await response.json();
  if (!validDigest(digest) || typeof email !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(email) ||
      !Number.isSafeInteger(expires) || expires <= Date.now() || expires > Date.now()+16*60*1000) throw Error('invalid invite');
  return {email, digest, expires};
}

async function savedGrant(db) {
  const {data, error} = await db.from('content').select('value').eq('key',storageKey).eq('published',false).maybeSingle();
  if (error) throw Error('unavailable');
  return data?.value || null;
}

export function canRead(grant, header, now=Date.now()) {
  if (!validDigest(grant?.digest) || !Number.isSafeInteger(grant.expires) || grant.expires<=now || !grant.actor) return false;
  const m = /^Bearer (noeul_ro_[a-f0-9]{64})$/.exec(header || '');
  return !!m && timingSafeEqual(Buffer.from(grant.digest,'hex'),createHash('sha256').update(m[1]).digest());
}

// Explicit allowlist. The admin order model also contains addresses, billing,
// private notes and receipts that do not belong in a sales dashboard.
export function projectWebsiteOrder(o) {
  if (o.order_source !== 'website' || !o.order_number || !o.items?.length) throw Error('invalid order');
  const {order_number, created_at, order_status, customer_name, customer_phone,
    total_amount, courier_name, tracking_number} = o;
  // Only report settled amounts from a consistent Toss ledger. Never expose
  // payment identifiers, admin notes, recovery messages or the payment instrument.
  const balance=o.payment_balance_amount;
  const verified=o.payment_provider==='toss' && !o.payment_recovery_required && !o.payment_needs_review &&
    !o.payment_mismatch && Number.isSafeInteger(total_amount) && Number.isSafeInteger(balance) &&
    (o.payment_provider_status==='CANCELED' && balance===0 ||
     o.payment_provider_status==='PARTIAL_CANCELED' && balance>0 && balance<total_amount);
  const payment_status=o.payment_mismatch||o.payment_needs_review||o.payment_recovery_required?'review':
    ['paid','refund_pending','refunded','failed','canceled','confirming','pending_payment'].includes(o.payment_status)?o.payment_status:null;
  return {order_number,created_at,order_status,customer_name,customer_phone,total_amount,payment_status,
    refunded_amount:verified?total_amount-balance:null,
    courier_name,tracking_number,order_source:'website',
    items:o.items.map(({product_name_ko,product_number,product_sku,color,size,length_type,quantity}) =>
      ({product_name_ko,product_number,product_sku,color,size,length_type,quantity}))};
}

export function registerNoeulCL(app,{database,adminGuard,adminOrderList,auditLog}) {
  app.get(connectPath,...adminGuard,async (_req,res)=>{
    secure(res);
    try {
      const grant=await savedGrant(database());
      return res.json({connected:!!grant,expires:grant?.expires || null});
    } catch {return res.status(503).json({code:'UNAVAILABLE'});}
  });

  app.post(connectPath,...adminGuard,async (req,res)=>{
    secure(res);
    if (req.headers.origin!=='https://www.noeul.me' || !req.is('application/json')) return unavailable(res);
    const {action,ticket}=req.body || {};
    try {
      const db=database(),grant=await savedGrant(db);
      if (action==='revoke') {
        if (!grant || grant.expires!==req.body.expires) return res.status(409).json({code:'CHANGED'});
        const {data,error}=await db.from('content').delete().eq('key',storageKey).eq('published',false)
          .eq('value->>digest',grant.digest).select('key');
        if (error || data?.length!==1) return res.status(409).json({code:'CHANGED'});
        await auditLog(req,'noeulcl.revoke',{table:'integration',id:'noeulcl'});
        return res.json({connected:false});
      }
      if (!['preview','approve'].includes(action)) return unavailable(res);
      const invite=await resolveInvite(ticket);
      if (action==='preview') return res.json({email:invite.email,expires:invite.expires});
      if (grant) return res.status(409).json({code:'ALREADY_CONNECTED'});
      if (invite.email!==req.body.email) return unavailable(res);
      const value={digest:invite.digest,actor:req.locals.session.user_id,expires:Date.now()+duration};
      const {error}=await db.from('content').insert({key:storageKey,value,published:false});
      if (error) return res.status(409).json({code:'SAVE_FAILED'});
      await auditLog(req,'noeulcl.approve',{table:'integration',id:'noeulcl'});
      return res.json({connected:true,expires:value.expires});
    } catch {return res.status(400).json({code:'INVALID_INVITE'});}
  });

  // No writes, arbitrary filters, exports or customer lookup on the integration route.
  app.get('/api/v1/noeulcl/orders',async (req,res)=>{
    secure(res);
    const header=req.headers.authorization;
    if (!/^Bearer noeul_ro_[a-f0-9]{64}$/.test(header || '')) return unavailable(res);
    const page=Number(req.query.page || 1);
    if (!Number.isSafeInteger(page) || page<1 || page>100 || Object.keys(req.query).some(k=>k!=='page'))
      return res.status(400).json({code:'INVALID_PAGE'});
    try {
      const db=database(),grant=await savedGrant(db);
      if (!canRead(grant,header)) return unavailable(res);
      const [staff,profile]=await Promise.all([
        db.from('staff_members').select('role,active').eq('user_id',grant.actor).maybeSingle(),
        db.from('profiles').select('disabled').eq('id',grant.actor).maybeSingle()
      ]);
      if (staff.error || profile.error || !staff.data?.active || !['super_admin','admin'].includes(staff.data.role) ||
          profile.data?.disabled!==false) return unavailable(res);
      const {data,count,error}=await db.from('orders').select('*',{count:'exact'}).eq('order_source','website').eq('history_archived', false)
        .order('created_at',{ascending:false}).order('id',{ascending:false}).range((page-1)*100,page*100-1);
      if (error || !Number.isSafeInteger(count) || !Array.isArray(data) ||
          data.some(o=>o.order_source!=='website')) throw Error('orders unavailable');
      const rows=(await adminOrderList(data)).map(projectWebsiteOrder);
      return res.json({rows,count,page,expires:grant.expires});
    } catch {return res.status(503).json({code:'ORDERS_UNAVAILABLE'});}
  });
}
