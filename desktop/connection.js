const statusEl = document.getElementById('status');
const serversEl = document.getElementById('servers');
const discoverButton = document.getElementById('discover');
const startButton = document.getElementById('startServer');
const connectButton = document.getElementById('connect');

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.style.color = isError ? '#fca5a5' : '#aab8cc';
}
function setBusy(busy) {
  discoverButton.disabled = busy;
  startButton.disabled = busy;
  connectButton.disabled = busy;
}
async function connect(hostOrHosts, port) {
  const hosts = Array.isArray(hostOrHosts) ? hostOrHosts.filter(Boolean) : [hostOrHosts];
  let lastError = null;
  setBusy(true);
  for (const host of hosts) {
    try {
      setStatus(`Conectando con ${host}...`);
      await window.zentalyDesktop.connectToServer(host, port);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  setStatus(lastError?.message || 'No se pudo conectar al servidor.', true);
  setBusy(false);
}
async function discover() {
  serversEl.replaceChildren();
  setBusy(true);
  setStatus('Buscando servidores ZENTALY en la red local...');
  try {
    const servers = await window.zentalyDesktop.discoverServers();
    if (!servers.length) {
      setStatus('No se encontraron servidores. Verifica que estén encendidos y en la misma LAN; también puedes conectar por nombre o IP.');
      return;
    }
    setStatus(`Se encontraron ${servers.length} servidor(es).`);
    if (servers.length === 1) {
      const server = servers[0];
      await connect([...server.addresses, server.hostname], server.port);
      return;
    }
    for (const server of servers) {
      const item = document.createElement('div');
      item.className = 'server';
      const details = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = server.hostname;
      const sub = document.createElement('small');
      sub.textContent = (server.addresses.length ? server.addresses.join(', ') : 'Nombre de red') + ` · Puerto ${server.port}`;
      details.append(title, sub);
      const button = document.createElement('button');
      button.textContent = 'Conectar';
      button.addEventListener('click', () => connect([...server.addresses, server.hostname], server.port));
      item.append(details, button);
      serversEl.append(item);
    }
  } catch (error) {
    setStatus(error.message || 'Falló la búsqueda en la LAN.', true);
  } finally {
    setBusy(false);
  }
}
startButton.addEventListener('click', async () => {
  try {
    setBusy(true);
    setStatus('Iniciando el servidor local y preparando SQLite...');
    await window.zentalyDesktop.startServer();
  } catch (error) {
    setStatus(error.message || 'No se pudo iniciar el servidor.', true);
    setBusy(false);
  }
});
discoverButton.addEventListener('click', discover);
connectButton.addEventListener('click', () => {
  const host = document.getElementById('host').value.trim();
  const port = Number(document.getElementById('port').value || 3000);
  connect(host, port);
});
discover();
