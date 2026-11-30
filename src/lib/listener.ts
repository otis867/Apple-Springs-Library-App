/**
 * Serve HTTPS and plain HTTP on the SAME port. The first byte of a TLS connection is 0x16 (handshake);
 * anything else is plain HTTP. This lets phones use https://<ip>:3000 while the host's own browser keeps
 * using http://localhost:3000 (no certificate warning), with no extra firewall port.
 */
import net from 'net';
import type http from 'http';
import type https from 'https';

export function dualProtocolServer(httpsServer: https.Server, httpServer: http.Server) {
  const sockets = new Set<net.Socket>();
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.once('data', buf => {
      socket.pause();
      socket.unshift(buf);
      (buf[0] === 0x16 ? httpsServer : httpServer).emit('connection', socket);
      process.nextTick(() => socket.resume());
    });
    socket.on('error', () => socket.destroy());
  });
  return Object.assign(server, { destroyAll: () => sockets.forEach(s => s.destroy()) });
}
