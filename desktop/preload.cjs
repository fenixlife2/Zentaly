const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('zentalyDesktop', {
  discoverServers: () => ipcRenderer.invoke('zentaly:discover'),
  connectToServer: (host, port) => ipcRenderer.invoke('zentaly:connect', host, port),
  startServer: () => ipcRenderer.invoke('zentaly:start-server'),
});
