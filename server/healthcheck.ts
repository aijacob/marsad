// Container health check: is the server accepting connections? It checks
// the socket rather than the API so a slow upstream publisher never gets a
// healthy container restarted.
import { connect } from 'node:net';

const port = Number(process.env.PORT ?? 3000);
const socket = connect({ host: '127.0.0.1', port, timeout: 3000 });
socket.on('connect', () => {
  socket.end();
  process.exit(0);
});
socket.on('timeout', () => process.exit(1));
socket.on('error', () => process.exit(1));
