import test from 'node:test';
import assert from 'node:assert/strict';
import { createLanDiscoveryPayload, getLanIpv4Addresses } from '../server/lanDiscovery.ts';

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
