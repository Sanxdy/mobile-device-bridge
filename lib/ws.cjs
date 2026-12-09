'use strict';

const crypto = require('crypto');
const EventEmitter = require('events');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 16 * 1024 * 1024;

function encodeFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf || '');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len <= 0xffff) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function acceptWebSocket(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  const upgrade = String(req.headers.upgrade || '').toLowerCase();
  if (upgrade !== 'websocket' || !key) {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return null;
  }

  const accept = crypto.createHash('sha1').update(String(key).trim() + WS_GUID).digest('base64');
  const responseHeaders = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
    '',
    '',
  ].join('\r\n');

  socket.setNoDelay(true);
  socket.write(responseHeaders);

  const client = new EventEmitter();
  client.socket = socket;
  client.closed = false;

  let buffer = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
  let fragOpcode = null;
  let fragChunks = [];

  const cleanup = (hadError) => {
    if (client.closed) return;
    client.closed = true;
    buffer = Buffer.alloc(0);
    fragChunks = [];
    client.emit('close', hadError);
  };

  client.writableLength = () => (socket.destroyed ? Infinity : socket.writableLength);

  client.sendBinary = (buf) => {
    if (client.closed || socket.destroyed || !socket.writable) return false;
    try {
      socket.write(encodeFrame(0x2, buf));
      return true;
    } catch {
      return false;
    }
  };

  client.sendText = (str) => {
    if (client.closed || socket.destroyed || !socket.writable) return false;
    try {
      socket.write(encodeFrame(0x1, Buffer.from(String(str), 'utf8')));
      return true;
    } catch {
      return false;
    }
  };

  client.close = (code = 1000, reason = '') => {
    if (client.closed) return;
    const reasonBuf = Buffer.from(String(reason || ''), 'utf8');
    const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
    payload.writeUInt16BE(code, 0);
    reasonBuf.copy(payload, 2);
    try {
      if (!socket.destroyed && socket.writable) {
        socket.end(encodeFrame(0x8, payload));
      } else {
        socket.destroy();
      }
    } catch {
      try { socket.destroy(); } catch { /* ignore */ }
    }
    cleanup(false);
  };

  function processFrames() {
    while (buffer.length >= 2 && !client.closed) {
      const b0 = buffer[0];
      const b1 = buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < 4) return;
        payloadLen = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buffer.length < 10) return;
        const bigLen = buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_FRAME_BYTES)) {
          client.close(1009, 'Frame too large');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_FRAME_BYTES) {
        client.close(1009, 'Frame too large');
        return;
      }

      const maskLen = masked ? 4 : 0;
      if (buffer.length < offset + maskLen + payloadLen) return;

      let payload = buffer.subarray(offset + maskLen, offset + maskLen + payloadLen);
      if (masked) {
        const mask = buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i] ^ mask[i & 3];
        }
        payload = unmasked;
      } else {
        payload = Buffer.from(payload);
      }

      buffer = buffer.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x8) {
        client.close(1000, 'Normal closure');
        return;
      }
      if (opcode === 0x9) {
        if (!socket.destroyed && socket.writable) {
          try { socket.write(encodeFrame(0xA, payload)); } catch { /* ignore */ }
        }
        continue;
      }
      if (opcode === 0xA) {
        continue;
      }

      if (opcode === 0x0) {
        if (fragOpcode === null) continue;
        fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(fragChunks);
          const op = fragOpcode;
          fragOpcode = null;
          fragChunks = [];
          client.emit('message', op === 0x1 ? full.toString('utf8') : full, op === 0x2);
        }
        continue;
      }

      if (!fin) {
        fragOpcode = opcode;
        fragChunks = [payload];
      } else {
        client.emit('message', opcode === 0x1 ? payload.toString('utf8') : payload, opcode === 0x2);
      }
    }
  }

  socket.on('data', (chunk) => {
    if (client.closed) return;
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    processFrames();
  });
  socket.on('error', (err) => {
    if (client.listenerCount('error') > 0) client.emit('error', err);
    cleanup(true);
  });
  socket.on('close', (hadError) => cleanup(hadError));

  if (buffer.length) processFrames();
  return client;
}

module.exports = {
  acceptWebSocket,
  encodeFrame,
};
