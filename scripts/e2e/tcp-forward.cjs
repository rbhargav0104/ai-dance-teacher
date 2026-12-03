// Plain TCP port forward, for CI only: lets browser checks on the runner reach the app inside the dev container at
// http://localhost:<port> (a secure context, so the fake webcam works), the way Codespaces forwards port 3000.
// Usage: node scripts/e2e/tcp-forward.cjs <listenPort> <targetHost> <targetPort>
const net = require('net');

const [listenPort, targetHost, targetPort] = process.argv.slice(2);
if (!listenPort || !targetHost || !targetPort) {
  console.error('usage: tcp-forward.cjs <listenPort> <targetHost> <targetPort>');
  process.exit(2);
}

const server = net.createServer((client) => {
  const upstream = net.connect(Number(targetPort), targetHost);
  const close = () => {
    client.destroy();
    upstream.destroy();
  };
  client.on('error', close);
  upstream.on('error', close);
  client.on('close', close);
  upstream.on('close', close);
  client.pipe(upstream);
  upstream.pipe(client);
});
server.listen(Number(listenPort), '127.0.0.1', () => {
  console.log(`forwarding 127.0.0.1:${listenPort} → ${targetHost}:${targetPort}`);
});
