import test from 'node:test';
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { createLanDiscoveryPayload, getLanIpv4Addresses, startLanDiscovery } from '../server/lanDiscovery.ts';

function receiveDiscovery(discoveryPort, request = 'ZENTALY_DISCOVER_V1', timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const socket = createSocket('udp4');
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('El servidor no respondió al descubrimiento LAN.'));
    }, timeoutMs);
    socket.once('error', (error) => {
      clearTimeout(timer);
      try { socket.close(); } catch {}
      reject(error);
    });
    socket.once('message', (message, remote) => {
      clearTimeout(timer);
      socket.close();
      try { resolve({ payload: JSON.parse(message.toString('utf8')), remote }); }
      catch (error) { reject(error); }
    });
    socket.bind(0, '127.0.0.1', () => {
      socket.send(Buffer.from(request), discoveryPort, '127.0.0.1');
    });
  });
}

async function getFreeUdpPort() {
  const socket = createSocket('udp4');
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(0, '127.0.0.1', resolve);
  });
  const port = socket.address().port;
  await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
  return port;
}

test('LAN discovery lists only non-loopback IPv4 addresses without duplicates', () => {
  const addresses = getLanIpv4Addresses({
    Ethernet: [
      { address: '192.168.1.20', family: 'IPv4', internal: false, netmask: '255.255.255.0', mac: '00:00:00:00:00:01', cidr: '192.168.1.20/24' },
      { address: '192.168.1.20', family: 'IPv4', internal: false, netmask: '255.255.255.0', mac: '00:00:00:00:00:01', cidr: '192.168.1.20/24' },
      { address: '127.0.0.1', family: 'IPv4', internal: true, netmask: '255.0.0.0', mac: '00:00:00:00:00:00', cidr: '127.0.0.1/8' },
      { address: 'fe80::1', family: 'IPv6', internal: false, netmask: 'ffff:ffff:ffff:ffff::', mac: '00:00:00:00:00:01', cidr: 'fe80::1/64', scopeid: 3 },
    ],
  });
  assert.deepEqual(addresses, ['192.168.1.20']);
});

test('LAN discovery payload exposes connection metadata only', () => {
  const payload = createLanDiscoveryPayload({
    serverId: 'server-test',
    hostName: 'CAJA-SERVIDOR',
    port: 3210,
    addresses: ['192.168.1.20'],
  });
  assert.deepEqual(payload, {
    type: 'ZENTALY_SERVER',
    protocol: 1,
    serverId: 'server-test',
    displayName: 'ZENTALY POS',
    hostname: 'CAJA-SERVIDOR',
    port: 3210,
    addresses: ['192.168.1.20'],
  });
  assert.equal('databasePath' in payload, false);
  assert.equal('users' in payload, false);
});

test('LAN discovery rejects invalid ports', () => {
  assert.throws(() => createLanDiscoveryPayload({ port: 70000 }), /Puerto LAN inválido/);
});

test('LAN discovery answers valid requests with connection details only', { timeout: 5000 }, async () => {
  const discoveryPort = await getFreeUdpPort();
  const server = startLanDiscovery({ port: 3047, discoveryPort });
  try {
    const { payload, remote } = await receiveDiscovery(discoveryPort);
    assert.equal(payload.type, 'ZENTALY_SERVER');
    assert.equal(payload.protocol, 1);
    assert.equal(payload.displayName, 'ZENTALY POS');
    assert.equal(payload.port, 3047);
    assert.equal(typeof payload.serverId, 'string');
    assert.ok(payload.serverId.length > 0);
    assert.equal(typeof payload.hostname, 'string');
    assert.ok(Array.isArray(payload.addresses));
    assert.equal(remote.address, '127.0.0.1');
    assert.deepEqual(Object.keys(payload).sort(), [
      'addresses', 'displayName', 'hostname', 'port', 'protocol', 'serverId', 'type',
    ]);
  } finally {
    server.close();
  }
});

test('LAN discovery ignores unrelated UDP messages', { timeout: 2500 }, async () => {
  const discoveryPort = await getFreeUdpPort();
  const server = startLanDiscovery({ port: 3048, discoveryPort });
  try {
    await assert.rejects(
      receiveDiscovery(discoveryPort, 'UNRELATED_BROADCAST', 350),
      /no respondió al descubrimiento LAN/,
    );
  } finally {
    server.close();
  }
});
