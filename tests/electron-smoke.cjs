// Run against a built Windows executable. The embedded server uses an isolated data directory.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function main() {
  assert.equal(process.platform, 'win32');
  assert.ok(process.argv[2], 'Pass the executable from win-unpacked');
  const executable = path.resolve(process.argv[2]);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cashi-electron-smoke-'));
  let child, exited, base, token;
  let lastOutput = "";

  async function launch() {
    const env = { ...process.env, CASHI_DATA_DIR: directory, CASHI_LISTEN_HOST: '127.0.0.1', MONGODB_URI: '' };
    delete env.ELECTRON_RUN_AS_NODE;
    lastOutput = "";
    child = spawn(executable, ['--start-hidden', '--disable-gpu', ...process.argv.slice(3)], { env, windowsHide: true });
    exited = once(child, 'exit');
    const port = await new Promise((resolve, reject) => {
      let output = '';
      const timeout = setTimeout(() => reject(new Error('Windows application startup timed out: ' + output)), 20_000);
      const collect = data => {
        output += data.toString();
        lastOutput = output;
        const match = output.match(/http:\/\/localhost:(\d+)/);
        if (match) { clearTimeout(timeout); resolve(match[1]); }
      };
      child.stdout.on('data', collect);
      child.stderr.on('data', collect);
      child.on('error', error => { clearTimeout(timeout); reject(error); });
      exited.then(() => { clearTimeout(timeout); reject(new Error('Windows application exited during startup: ' + output)); });
    });
    base = 'http://127.0.0.1:' + port;
    const result = await fetch(base + '/', { headers: { Connection: 'close' } });
    assert.ok(result.ok);
    const asset = (await result.text()).match(/src="([^"]+assets\/[^"]+.js)"/);
    assert.ok(asset, 'The production renderer entry is present');
    assert.ok((await fetch(new URL(asset[1], base), { headers: { Connection: 'close' } })).ok, 'The renderer bundle is served');
  }

  async function stop() {
    if (!child) return;
    if (child.exitCode === null && child.signalCode === null && child.pid) child.kill();
    if (child.pid) await exited;
    child = undefined;
  }

  async function api(endpoint, body, expected = 200) {
    const headers = { Connection: 'close', ...(token ? { Authorization: 'Bearer ' + token } : {}) };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + endpoint, { method: body === undefined ? 'GET' : 'POST', headers,
      body: body === undefined ? undefined : JSON.stringify(body) });
    const value = await response.text();
    assert.equal(response.status, expected, endpoint + ': ' + value);
    return JSON.parse(value);
  }

  try {
    await launch();
    assert.equal(await api('/api/settings'), null);
    await api('/api/settings', { businessNameAr: 'Isolated Windows test', adminName: 'Test Operator', adminUsername: 'test-operator',
      adminPassword: 'isolated-windows-test-passphrase', adminPin: '3976' });
    token = (await api('/api/auth/login', { username: 'test-operator', password: 'isolated-windows-test-passphrase' })).token;
    const product = await api('/api/products', { nameAr: 'Test item', price: 100, trackInventory: false });
    const shiftA = await api('/api/shifts/open', { openingCash: 200 });
    function sale(quantity, method) {
      const total = quantity * 100;
      return { id: randomUUID(), shiftId: shiftA.id, orderType: 'takeaway', subtotal: total, total,
        items: [{ productId: product.id, quantity }], payments: [{ method, amount: total, tendered: method === 'cash' ? total : 0 }] };
    }
    const cash = sale(30, 'cash');
    await api('/api/orders/sync', cash);
    await api('/api/orders/sync', sale(20, 'card'));
    const closed = await api('/api/shifts/' + shiftA.id + '/close', { actualCash: 3200 });
    assert.equal(closed.reconciliation.totalSales, 5000);
    assert.equal(closed.reconciliation.expectedCash, 3200);

    await stop();
    await launch();
    assert.equal(await api('/api/shifts/active'), null);
    const shiftB = await api('/api/shifts/open', { openingCash: 150 });
    assert.notEqual(shiftB.id, shiftA.id);
    const next = await api('/api/shifts/' + shiftB.id + '/report');
    for (const field of ['totalSales', 'cashSales', 'cardSales', 'orderCount']) assert.equal(next[field], 0);
    assert.equal(next.expectedCash, 150);
    assert.deepEqual(await api('/api/reports/end-of-day?shiftId=' + shiftA.id), closed.zReport);
    assert.equal((await api('/api/orders/sync', cash)).duplicated, true);
    const delayed = sale(1, 'cash');
    assert.equal((await api('/api/orders/sync', delayed, 409)).reconciliationId, delayed.id);
    console.log('Windows Electron restart passed. Shift A: 5000 sales, 3200 expected cash. Shift B: 0 sales, 150 expected cash.');
  } catch (error) {
    console.error(lastOutput);
    throw error;
  } finally {
    await stop();
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
