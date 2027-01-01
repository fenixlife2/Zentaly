import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

async function getFreePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No se pudo reservar un puerto de prueba.');
  const port = address.port;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForHealth(baseUrl, child) {
  const deadline = Date.now() + 15000;
  let lastError;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Servidor de prueba terminó con código ${child.exitCode}.`);
    try {
      const response = await fetch(`${baseUrl}/api/system/lan-health`);
      if (response.ok) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw lastError || new Error('El servidor de prueba no inició a tiempo.');
}

test('desktop server starts with an empty SQLite DB and allows exactly one local first-admin setup', { timeout: 30000 }, async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zentaly-desktop-smoke-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ZENTALY_PORT: String(port),
      ZENTALY_DATA_DIR: dataDir,
      ZENTALY_PRODUCTION_SETUP: 'true',
      ZENTALY_DISABLE_LAN_DISCOVERY: 'true',
      ZENTALY_WEB_DIST_DIR: path.join(process.cwd(), 'dist'),
    },
    stdio: 'ignore',
  });

  try {
    await waitForHealth(baseUrl, child);

    const before = await fetch(`${baseUrl}/api/auth/users`).then((response) => response.json());
    assert.equal(before.setupRequired, true);
    assert.equal(before.setupAllowed, true);
    assert.deepEqual(before.users, []);

    const setupResponse = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Administrador de prueba', username: 'admin.test', pin: 'Prueba-123456' }),
    });
    assert.equal(setupResponse.status, 201);
    const setup = await setupResponse.json();
    assert.equal(setup.user.username, 'admin.test');
    assert.equal(setup.user.role, 'admin');
    assert.ok(setup.token);
    assert.equal('pin' in setup.user, false);

    const duplicate = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Segundo administrador', username: 'admin.second', pin: 'Prueba-123456' }),
    });
    assert.equal(duplicate.status, 409);

    const bootstrapResponse = await fetch(`${baseUrl}/api/bootstrap`, {
      headers: { Authorization: `Bearer ${setup.token}` },
    });
    assert.equal(bootstrapResponse.status, 200);
    const bootstrap = await bootstrapResponse.json();
    assert.equal(bootstrap.users.length, 1);
    assert.deepEqual(bootstrap.products, []);
    assert.deepEqual(bootstrap.sales, []);
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timeout = setTimeout(resolve, 3000);
        child.once('exit', () => { clearTimeout(timeout); resolve(); });
      });
    }
    await rm(dataDir, { recursive: true, force: true });
  }
});
