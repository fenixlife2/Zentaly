const { app, BrowserWindow, ipcMain } = require('electron');
const dgram = require('node:dgram');
const net = require('node:net');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const DISCOVERY_PORT = 45871;
const DISCOVERY_REQUEST = 'ZENTALY_DISCOVER_V1';
let mainWindow = null;
let serverModule = null;
let localServerUrl = null;
let isQuitting = false;

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 860,
    minHeight: 620,
    title: 'ZENTALY POS',
    backgroundColor: '#0b1220',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  if (localServerUrl) mainWindow.loadURL(localServerUrl);
  else mainWindow.loadFile(path.join(__dirname, 'connection.html'));
  mainWindow.on('closed', () => { mainWindow = null; });
}

function discoverLanServers(timeoutMs = 1800) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const found = new Map();
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      try { socket.close(); } catch {}
      resolve([...found.values()]);
    };
    socket.on('error', finish);
    socket.on('message', (message) => {
      try {
        const data = JSON.parse(message.toString('utf8'));
        if (data?.type !== 'ZENTALY_SERVER' || data.protocol !== 1 ||
            typeof data.serverId !== 'string' || !data.serverId.trim() ||\n            !Number.isInteger(data.port) || data.port < 1 || data.port > 65535) return;
        const addresses = Array.isArray(data.addresses)
          ? data.addresses.filter((value) => typeof value === 'string' && net.isIP(value) === 4)
          : [];
        found.set(data.serverId, {
          serverId: data.serverId,
          displayName: data.displayName || 'ZENTALY POS',
          hostname: String(data.hostname || 'Servidor ZENTALY'),
          port: data.port,
          addresses,
        });
      } catch {}
    });
    socket.bind(0, '0.0.0.0', () => {
      socket.setBroadcast(true);
      const request = Buffer.from(DISCOVERY_REQUEST, 'utf8');
      socket.send(request, DISCOVERY_PORT, '255.255.255.255', (error) => {
        if (error) finish();
      });
    });
    setTimeout(finish, timeoutMs).unref?.();
  });
}

function findAvailablePort(start = 3000, end = 3010) {
  const check = (port) => new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '0.0.0.0', () => probe.close(() => resolve(true)));
  });
  return (async () => {
    for (let port = start; port <= end; port += 1) {
      if (await check(port)) return port;
    }
    throw new Error('No hay un puerto disponible entre 3000 y 3010 para iniciar ZENTALY.');
  })();
}

async function waitForServer(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1200) });
      if (response.ok) {
        const body = await response.json();
        if (body?.ok && body?.service === 'zentaly') return;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(lastError?.message || 'El servidor local no respondió a tiempo.');
}

function validateHost(host) {
  const value = String(host || '').trim();
  return value.length > 0 && value.length <= 253 &&
    /^[a-zA-Z0-9.-]+$/.test(value) && !value.startsWith('-');
}

ipcMain.handle('zentaly:discover', () => discoverLanServers());

ipcMain.handle('zentaly:connect', async (_event, host, portValue) => {
  const port = Number(portValue || 3000);
  if (!validateHost(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Nombre de equipo, IP o puerto inválido.');
  }
  const baseUrl = `http://${host.trim()}:${port}`;
  await waitForServer(`${baseUrl}/api/system/lan-health`, 5000);
  await mainWindow.loadURL(baseUrl);
  return { ok: true, url: baseUrl };
});

ipcMain.handle('zentaly:start-server', async () => {
  if (serverModule && localServerUrl) return { ok: true, url: localServerUrl };
  const port = await findAvailablePort();
  process.env.NODE_ENV = 'production';
  process.env.ZENTALY_PORT = String(port);
  process.env.ZENTALY_DATA_DIR = path.join(app.getPath('userData'), 'data');
  process.env.ZENTALY_PRODUCTION_SETUP = 'true';
  process.env.ZENTALY_WEB_DIST_DIR = path.join(app.getAppPath(), 'dist');
  const serverEntry = path.join(app.getAppPath(), 'dist-server', 'server.mjs');
  try {
    serverModule = await import(pathToFileURL(serverEntry).href);
    const url = `http://127.0.0.1:${port}`;
    localServerUrl = url;
    await waitForServer(`${url}/api/system/lan-health`);
    await mainWindow.loadURL(url);
    return { ok: true, url };
  } catch (error) {
    if (serverModule?.stopServer) {
      try { await serverModule.stopServer(); } catch {}
    }
    serverModule = null;
    localServerUrl = null;
    throw error;
  }
});

app.whenReady().then(() => {
  if (hasSingleInstanceLock) createWindow();
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && hasSingleInstanceLock) createWindow();
});
app.on('before-quit', (event) => {
  if (!serverModule || isQuitting) return;
  event.preventDefault();
  isQuitting = true;
  const runningServer = serverModule;
  serverModule = null;
  Promise.resolve(runningServer.stopServer?.()).finally(() => {
    localServerUrl = null;
    app.quit();
  });
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
