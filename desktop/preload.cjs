const { contextBridge, ipcRenderer } = require('electron');

// Expose privileged desktop IPC only on the local connection chooser, never to the
// application pages loaded from a LAN server.
if (window.location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('zentalyDesktop', {
    discoverServers: () => ipcRenderer.invoke('zentaly:discover'),
    connectToServer: (host, port) => ipcRenderer.invoke('zentaly:connect', host, port),
    startServer: () => ipcRenderer.invoke('zentaly:start-server'),
  });
}
