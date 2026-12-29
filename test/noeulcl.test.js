import { test,expect,vi,afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import {createHash,randomBytes} from 'node:crypto';
import {canRead,projectWebsiteOrder,registerNoeulCL} from '../server/noeulcl.js';

const secret='noeul_ro_'+randomBytes(32).toString('hex');
const digest=createHash('sha256').update(secret).digest('hex');
const order={order_source:'website',order_number:'X',created_at:'2026-01-02',total_amount:1000,
  order_status:'paid',customer_name:'sample',customer_email:'private',address:'private',
  payment_key_masked:'private',items:[{product_name_ko:'shirt',quantity:1,private:'private'}]};
const auth='Bearer '+secret;
const connect='/api/v1/admin/noeulcl',route='/api/v1/noeulcl/orders';
afterEach(()=>{vi.unstubAllGlobals();});

test('NoeulCL projects only approved website fields and cannot read expired grants',()=>{
  expect(JSON.stringify(projectWebsiteOrder(order))).not.toContain('private');
  expect(()=>projectWebsiteOrder({...order,order_source:'instagram'})).toThrow();
  const grant={digest,expires:200,actor:'admin'};
  expect(canRead(grant,auth,100)).toBe(true);
  expect(canRead(grant,auth,200)).toBe(false);
  expect(canRead(grant,auth+'x',100)).toBe(false);
  expect(canRead(grant,undefined,100)).toBe(false);
});

test('admin approval, account binding, staff removal, read-only access and revocation',async()=>{
  const app=express();
  app.use(express.json());
  let stored, active=true;
  const filters=[];
  const database=()=>({from:table=>{
    let removing=false;
    const chain={
      select:()=>removing?{data:[{}]}:chain,
      eq:(field,value)=>{
        if(table==='orders')filters.push([field,value]);
        if(removing&&field==='value->>digest'&&stored?.value?.digest===value)stored=undefined;
        return chain;
      },
      maybeSingle:()=>({data:table==='content'?stored:table==='staff_members'?{role:'admin',active}:{disabled:false}}),
      insert:entry=>{stored=entry;return {};},
      delete:()=>{removing=true;return chain;},order:()=>chain,
      range:()=>({data:[order],count:1})
    };
    return chain;
  }});
  const adminGuard=[(req,res,next)=>{
    if(!req.get('X-Test-Admin'))return res.sendStatus(401);
    req.locals={session:{user_id:'admin'}};
    next();
  }];
  registerNoeulCL(app,{database,adminGuard,adminOrderList:async rows=>rows,auditLog:vi.fn()});
  const email='sample@example.invalid',ticket='x'.repeat(96);
  const stub=vi.fn(async()=>Response.json({email,digest,expires:Date.now()+60000}));
  vi.stubGlobal('fetch',stub);
  const admin=(data,origin='https://www.noeul.me')=>request(app).post(connect).set('X-Test-Admin','yes').set('Origin',origin).send(data);
  const read=()=>request(app).get(route).set('Authorization',auth);
  const body={action:'approve',email,ticket};
  await request(app).post(connect).send(body).expect(401);
  await admin(body,'https://example.invalid').expect(403);
  await read().expect(403);
  await admin({...body,email:'other@example.invalid'}).expect(403);
  expect((await admin({action:'preview',ticket}).expect(200)).body.email).toBe(email);
  expect(stored).toBeUndefined();
  const result=await admin(body).expect(200);
  expect(stub.mock.calls[0][0]).toBe('https://www.noeulcl.com/api/noeul-pair');
  expect(stored.published).toBe(false);
  expect(JSON.stringify(stored)).not.toContain(secret);
  await admin(body).expect(409);
  await request(app).get(route+'?source=other').set('Authorization',auth).expect(400);
  await request(app).post(route).set('Authorization',auth).expect(404);
  const response=await read().expect(200);
  expect(response.body.rows).toHaveLength(1);
  expect(filters).toEqual([['order_source','website'],['history_archived',false]]);
  expect(JSON.stringify(response.body)).not.toContain('private');
  active=false;
  await read().expect(403);
  active=true;
  await admin({action:'revoke',expires:result.body.expires}).expect(200);
  await read().expect(403);
});

test('website item numbers and confirmed refunds are projected without payment references',()=>{
  const sample={...order,items:[{...order.items[0],product_number:'0052',product_sku:'0052-M'}],
    payment_status:'paid',payment_provider:'toss',payment_provider_status:'PARTIAL_CANCELED',
    payment_balance_amount:750,payment_key:'private'};
  const row=projectWebsiteOrder(sample);
  expect(row.items[0]).toMatchObject({product_number:'0052',product_sku:'0052-M'});
  expect(row.refunded_amount).toBe(250);
  expect(JSON.stringify(row)).not.toContain('private');
  for(const change of [{payment_provider:'manual'},{payment_mismatch:true},{payment_recovery_required:true},
    {payment_needs_review:true},{payment_provider_status:'DONE'},{payment_balance_amount:null},{payment_balance_amount:-1}])
    expect(projectWebsiteOrder({...sample,...change}).refunded_amount).toBeNull();
  expect(projectWebsiteOrder({...sample,payment_provider_status:'CANCELED',payment_balance_amount:0}).refunded_amount).toBe(1000);
});
