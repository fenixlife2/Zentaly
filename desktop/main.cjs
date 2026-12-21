const { app, BrowserWindow, shell } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const http = require('http');

const PORT = 3000;
let mainWindow = null;
let serverProcess = null;

function waitForServer(url, retries = 40) {
  return new Promise((resolve, reject) => {
    const attempt = (left) => {
      const req = http.get(url, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (left <= 0) return reject(new Error('El servidor local no respondió a tiempo.'));
        setTimeout(() => attempt(left - 1), 250);
      });
    };
    attempt(retries);
  });
}

function startLocalBackend() {
  const appRoot = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..');
  const dataDir = path.join(app.getPath('userData'), 'data');
  serverProcess = spawn(process.execPath, [path.join(appRoot, 'server.ts')], {
    cwd: appRoot,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ELECTRON_RUN_AS_NODE: '1',
      ZENTALY_DATA_DIR: dataDir,
    },
    stdio: 'ignore',
  });
}

async function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 768,
    minWidth: 1024,
    minHeight: 640,
    title: 'ZENTALY POS',
    backgroundColor: '#000000',
    icon: path.join(__dirname, '..', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  const url = `http://127.0.0.1:${PORT}`;
  await waitForServer(url);
  await mainWindow.loadURL(url);
  mainWindow.maximize();

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  startLocalBackend();
  await createMainWindow();
});

app.on('window-all-closed', () => {
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }
});
