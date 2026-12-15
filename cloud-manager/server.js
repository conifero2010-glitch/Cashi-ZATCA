import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Static files serving
app.use(express.static(path.join(__dirname, 'public')));

const branchId = process.env.CASHI_BRANCH_ID || 'main';
const syncSecret = process.env.CASHI_CLOUD_SYNC_TOKEN || '';
const viewerPin = process.env.CASHI_CLOUD_MANAGER_PIN || '';
const viewerSecret = process.env.CASHI_CLOUD_SESSION_SECRET || '';
if (!/^[a-zA-Z0-9_-]{1,64}$/.test(branchId) || syncSecret.length < 32 || viewerSecret.length < 32 || !/^\d{6}$/.test(viewerPin)) {
  throw new Error('Configure CASHI_BRANCH_ID, CASHI_CLOUD_SYNC_TOKEN, CASHI_CLOUD_SESSION_SECRET, and CASHI_CLOUD_MANAGER_PIN');
}

const localFile = path.resolve(process.env.CASHI_CLOUD_DATA_FILE || path.join(__dirname, 'db.json'));
const storageKey = branchId === 'main' ? 'db' : 'branch:' + branchId;
const pool = process.env.DATABASE_URL ? new (await import('pg')).default.Pool({ connectionString: process.env.DATABASE_URL }) : null;
if (pool) await pool.query('CREATE TABLE IF NOT EXISTS store_data (key VARCHAR(255) PRIMARY KEY, value TEXT NOT NULL)');
const empty = () => ({ orders: [], shifts: [], lowStock: [] });
let localWrites = Promise.resolve();

function readLocal() {
  try { return JSON.parse(fs.readFileSync(localFile, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return empty(); throw error; }
}

async function getDb() {
  if (!pool) return readLocal();
  const result = await pool.query('SELECT value FROM store_data WHERE key = $1', [storageKey]);
  return result.rows.length ? JSON.parse(result.rows[0].value) : empty();
}

async function updateReplica(mutate) {
  if (!pool) {
    const task = localWrites.then(() => {
      const next = mutate(readLocal());
      if (!next) return false;
      const temporary = localFile + '.' + crypto.randomUUID() + '.tmp';
      try {
        fs.writeFileSync(temporary, JSON.stringify(next), { flag: 'wx', mode: 0o600, flush: true });
        fs.renameSync(temporary, localFile);
      } finally { fs.rmSync(temporary, { force: true }); }
      return true;
    });
    localWrites = task.catch(() => {});
    return task;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('INSERT INTO store_data(key, value) VALUES ($1, $2) ON CONFLICT DO NOTHING', [storageKey, JSON.stringify(empty())]);
    const result = await client.query('SELECT value FROM store_data WHERE key = $1 FOR UPDATE', [storageKey]);
    const next = mutate(JSON.parse(result.rows[0].value));
    if (next) await client.query('UPDATE store_data SET value = $2 WHERE key = $1', [storageKey, JSON.stringify(next)]);
    await client.query('COMMIT');
    return !!next;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

function equal(left, right) {
  if (typeof left !== 'string') return false;
  const a = Buffer.from(left), b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function authorizeSync(req, res, next) {
  if (!equal(req.get('Authorization'), 'Bearer ' + syncSecret)) return res.sendStatus(401);
  if (req.get('X-Branch-ID') !== branchId) return res.sendStatus(403);
  next();
}

function signature(value) { return crypto.createHmac('sha256', viewerSecret).update(value).digest('hex'); }

function authorizeView(req, res, next) {
  const token = /^Bearer ([^ ]+)$/.exec(req.get('Authorization') || '')?.[1] || '';
  const [expiry, nonce, signed, ...extra] = token.split('.');
  if (extra.length || !signed || !nonce || !/^\d+$/.test(expiry) || Number(expiry) <= Date.now() || !equal(signed, signature(expiry + '.' + nonce))) return res.sendStatus(401);
  next();
}

const attempts = new Map();
let cleanup = 0;
app.post('/api/manager/auth', (req, res) => {
  const now = Date.now();
  if (now >= cleanup) {
    for (const [key, record] of attempts) if (record.expiry <= now) attempts.delete(key);
    cleanup = now + 60_000;
  }
  let record = attempts.get(req.ip);
  if (!record || record.expiry <= now) {
    record = { count: 0, expiry: now + 60_000 };
    attempts.set(req.ip, record);
  }
  if (++record.count > 6) return res.sendStatus(429);
  if (!equal(req.body.pin, viewerPin)) return res.sendStatus(401);
  const unsigned = (now + 60 * 60 * 1000) + '.' + crypto.randomUUID();
  res.json({ success: true, token: unsigned + '.' + signature(unsigned) });
});

const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res)).catch(next);

// Active shift
app.get('/api/shifts/active', authorizeView, asyncRoute(async (req, res) => {
  const db = await getDb();
  if (db.projection) return res.json(db.projection.activeShift);
  const active = (db.shifts || []).find(s => s.status === 'open' || (s.openedAt && !s.closedAt));
  res.json(active || null);
}));

// Low stock items
app.get('/api/reports/low-stock', authorizeView, asyncRoute(async (req, res) => {
  const db = await getDb();
  res.json(db.projection?.lowStock || db.lowStock || []);
}));

// Latest orders
app.get('/api/orders/latest', authorizeView, asyncRoute(async (req, res) => {
  const limit = parseInt(req.query.limit) || 20;
  const db = await getDb();
  const sorted = (db.projection?.recentOrders || db.orders || []).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  res.json(sorted.slice(0, limit));
}));

// Sales summary metrics
app.get('/api/reports/sales-summary', authorizeView, asyncRoute(async (req, res) => {
  const db = await getDb();
  if (db.projection) return res.json(db.projection.summary);
  const orders = db.orders || [];

  const activeOrders = orders.filter(o => o.status === 'completed' || o.status === 'partially_refunded' || o.status === 'refunded');
  const totalSales = activeOrders.reduce((sum, o) => sum + (o.total - (o.refundedAmount || 0)), 0);
  
  const totalCost = activeOrders.reduce((sum, o) => {
    return sum + (o.items || []).reduce((itemSum, item) => {
      const prod = (db.products || []).find(p => p.id === item.productId);
      const activeQty = item.quantity - (item.refundedQuantity || 0);
      return itemSum + (prod ? (prod.cost || 0) * activeQty : 0);
    }, 0);
  }, 0);

  const profit = totalSales - totalCost;
  const totalTax = activeOrders.reduce((sum, o) => sum + (o.taxAmount || 0), 0);
  const avgOrderValue = activeOrders.length > 0 ? totalSales / activeOrders.length : 0;

  // Categories Sales
  const categorySalesMap = {};
  activeOrders.forEach(o => {
    (o.items || []).forEach(item => {
      const activeQty = item.quantity - (item.refundedQuantity || 0);
      if (activeQty <= 0) return;
      const prod = (db.products || []).find(p => p.id === item.productId);
      const catId = prod ? prod.categoryId : 'other';
      const cat = (db.categories || []).find(c => c.id === catId);
      const catName = cat ? cat.nameAr : 'تصنيفات أخرى';
      categorySalesMap[catName] = (categorySalesMap[catName] || 0) + (item.unitPrice * activeQty);
    });
  });

  const categorySales = Object.keys(categorySalesMap).map(name => ({
    name,
    value: categorySalesMap[name]
  }));

  // Chart Data (Last 7 Days)
  const chartDataMap = {};
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const dateStr = d.toISOString().split('T')[0];
    chartDataMap[dateStr] = 0;
  }

  activeOrders.forEach(o => {
    const dateStr = new Date(o.createdAt).toISOString().split('T')[0];
    if (chartDataMap[dateStr] !== undefined) {
      chartDataMap[dateStr] += (o.total - (o.refundedAmount || 0));
    }
  });

  const chartData = Object.keys(chartDataMap).map(date => ({
    date,
    sales: chartDataMap[date]
  })).sort((a, b) => new Date(a.date) - new Date(b.date));

  // Staff Performance
  const staffMap = {};
  activeOrders.forEach(o => {
    const name = o.cashierName || 'كاشير';
    staffMap[name] = (staffMap[name] || 0) + (o.total - (o.refundedAmount || 0));
  });

  const staffPerformance = Object.keys(staffMap).map(name => ({
    name,
    sales: staffMap[name]
  })).sort((a, b) => b.sales - a.sales);

  res.json({
    totalSales,
    totalCost,
    profit,
    totalTax,
    avgOrderValue,
    orderCount: activeOrders.length,
    categorySales,
    chartData,
    staffPerformance
  });
}));

const clients = new Set();
app.get('/api/orders/stream', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
  res.write('data: {"type":"connected"}\n\n');
  req.on('close', () => clients.delete(res));
  clients.add(res);
});

app.post('/api/cloud-sync/test', authorizeSync, (_req, res) => res.json({ success: true }));
app.post('/api/cloud/test', authorizeSync, (_req, res) => res.json({ success: true }));

// Legacy clients cannot write finalized invoices or replace the cloud read model.
for (const endpoint of ['/api/cloud-sync/orders', '/api/cloud-sync/full-state']) {
  app.post(endpoint, authorizeSync, (_req, res) => res.sendStatus(410));
}

export function projectionIsValid(projection) {
  const id = value => typeof value === 'string' && value.length > 0 && value.length <= 128;
  const validAmount = value => typeof value === 'number' && Number.isSafeInteger(Math.round(value * 100)) && Math.abs(value * 100 - Math.round(value * 100)) < 0.000001;
  return !!projection && Number.isSafeInteger(projection.revision) && projection.revision >= 0 && id(projection.branchId) &&
    (projection.activeShift === null || (id(projection.activeShift?.id) && projection.activeShift.status === 'open' && validAmount(projection.activeShift.openingCash))) &&
    Array.isArray(projection.lowStock) && projection.lowStock.length <= 1000 && Array.isArray(projection.recentOrders) && projection.recentOrders.length <= 100 &&
    projection.recentOrders.every(order => id(order?.id) && validAmount(order.total) && Number.isSafeInteger(order.orderNumber) &&
      ['dine_in', 'takeaway', 'delivery'].includes(order.orderType) && Number.isFinite(Date.parse(order.createdAt)) &&
      Array.isArray(order.items) && order.items.every(line => typeof line?.productNameSnapshot === 'string' && Number.isSafeInteger(line.quantity) && line.quantity > 0)) &&
    !!projection.summary && ['totalSales', 'cashSales', 'cardSales', 'totalTax'].every(key => validAmount(projection.summary[key])) &&
    Number.isSafeInteger(projection.summary.orderCount) && projection.summary.orderCount >= 0;
}

app.post('/api/cloud-sync/reporting', authorizeSync, asyncRoute(async (req, res) => {
  const next = req.body;
  if (!projectionIsValid(next) || next.branchId !== branchId) return res.sendStatus(400);
  const changed = await updateReplica(db => {
    const current = db.projection;
    if (current && (current.revision > next.revision || (current.revision === next.revision && !isDeepStrictEqual(current, next)))) {
      throw Object.assign(new Error('Cloud report revision conflict'), { status: 409 });
    }
    return current?.revision === next.revision ? null : { ...db, projection: next };
  });
  if (changed) for (const client of clients) client.write('data: {"type":"report-updated"}\n\n');
  res.json({ success: true, revision: next.revision });
}));

// Single Page Application routing fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use((error, _req, res, _next) => {
  if (error.status === 409) return res.sendStatus(409);
  console.error('Cloud reporting request failed', error.code || error.name);
  res.sendStatus(error.status === 400 || error.status === 413 ? error.status : 503);
});

const server = app.listen(Number(PORT), process.env.CASHI_CLOUD_LISTEN_HOST || '0.0.0.0', () => {
  console.log(`Cashi Cloud remote server running on port ${server.address().port}`);
});
