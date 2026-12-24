import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { registerAdminRoutes } from '../api/admin.js';

async function searchProducts(search, filters = {}) {
  const products = {
    select: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    range: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    or: vi.fn().mockReturnThis(),
    data: [],
    count: 0,
  };
  const next = (_req, _res, done) => done();
  const app = express();
  registerAdminRoutes(app, {
    database: () => ({ from: () => products }),
    error: (res, code, message) => res.status(code).json({ message }),
    auditLog: vi.fn(),
    authenticate: next,
    staff: () => next,
    stepUp: next,
  });
  await request(app)
    .get('/api/v1/admin/products')
    .query({ search, ...filters })
    .expect(200);
  return products;
}

describe('admin product number search', () => {
  it('matches a bare number against product ID, SKU and name while retaining filters', async () => {
    const q = await searchProducts(' 427 ', { filterType: 'new', page: 2 });
    expect(q.or).toHaveBeenCalledWith(
      'name_ko.ilike.%427%,name_en.ilike.%427%,sku.ilike.%427%,id.eq.427',
    );
    expect(q.eq).toHaveBeenCalledWith('is_new', true);
    expect(q.range).toHaveBeenCalledWith(20, 39);
  });
  it.each(['#427', '# 427', 'ID: 427'])('limits %s to one ID', async (value) => {
    const q = await searchProducts(value);
    expect(q.eq).toHaveBeenCalledWith('id', 427);
    expect(q.or).not.toHaveBeenCalled();
  });
  it.each(['SKU: 8407', '품번:8407'])('supports copied product numbers: %s', async (value) => {
    const q = await searchProducts(value);
    expect(q.eq).toHaveBeenCalledWith('sku', '8407');
    expect(q.or).not.toHaveBeenCalled();
  });
  it('preserves leading zeros in a SKU', async () => {
    const q = await searchProducts('00427');
    expect(q.or).toHaveBeenCalledWith(expect.stringContaining('sku.ilike.%00427%,id.eq.427'));
  });
  it.each(['기모', 'S-004', '9999999999999999999999'])(
    'keeps %s as a text search',
    async (value) => {
      const q = await searchProducts(value);
      expect(q.or).toHaveBeenCalledWith(
        `name_ko.ilike.%${value}%,name_en.ilike.%${value}%,sku.ilike.%${value}%`,
      );
    },
  );
});
