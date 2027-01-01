import { randomUUID } from 'node:crypto';
import { createSocket, type RemoteInfo } from 'node:dgram';
import { hostname, networkInterfaces, type NetworkInterfaceInfo } from 'node:os';

export const ZENTALY_DISCOVERY_PORT = 45871;
export const ZENTALY_DISCOVERY_REQUEST = 'ZENTALY_DISCOVER_V1';

export interface LanDiscoveryPayload {
  type: 'ZENTALY_SERVER';
  protocol: 1;
  serverId: string;
  displayName: 'ZENTALY POS';
  hostname: string;
  port: number;
  addresses: string[];
}

type NetworkInterfaces = NodeJS.Dict<NetworkInterfaceInfo[]>;

export function getLanIpv4Addresses(interfaces: NetworkInterfaces = networkInterfaces()): string[] {
  const addresses = new Set<string>();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal && entry.address !== '127.0.0.1') {
        addresses.add(entry.address);
      }
    }
  }
  return [...addresses];
}

export function createLanDiscoveryPayload(options: {
  serverId?: string;
  hostName?: string;
  port?: number;
  addresses?: string[];
} = {}): LanDiscoveryPayload {
  const port = Number(options.port ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Puerto LAN inválido para ZENTALY.');
  }
  return {
    type: 'ZENTALY_SERVER',
    protocol: 1,
    serverId: options.serverId || randomUUID(),
    displayName: 'ZENTALY POS',
    hostname: options.hostName || hostname(),
    port,
    addresses: options.addresses || getLanIpv4Addresses(),
  };
}

/**
 * Responds only to the ZENTALY discovery request. It never exposes database
 * paths, user data, or authentication information over the LAN broadcast port.
 */
export function startLanDiscovery(options: { port?: number; discoveryPort?: number } = {}): { close: () => void } {
  const payload = createLanDiscoveryPayload({ port: options.port });
  const socket = createSocket({ type: 'udp4', reuseAddr: true });
  let closed = false;

  socket.on('error', (error) => {
    console.error('[ZENTALY LAN] Error en descubrimiento:', error.message);
    if (!closed) {
      try { socket.close(); } catch { /* already closed */ }
      closed = true;
    }
  });

  socket.on('message', (message, remote: RemoteInfo) => {
    if (message.toString('utf8').trim() !== ZENTALY_DISCOVERY_REQUEST) return;
    if (closed) return;
    const response = Buffer.from(JSON.stringify(payload), 'utf8');
    socket.send(response, remote.port, remote.address, (error) => {
      if (error) console.warn('[ZENTALY LAN] No se pudo responder al cliente:', error.message);
    });
  });

  socket.bind(options.discoveryPort ?? ZENTALY_DISCOVERY_PORT, '0.0.0.0', () => {
    if (!closed) socket.setBroadcast(true);
  });

  return {
    close: () => {
      if (closed) return;
      closed = true;
      try { socket.close(); } catch { /* already closed */ }
    },
  };
}
