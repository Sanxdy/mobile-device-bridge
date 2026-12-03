'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { getPreviewDir, getPulledDir } = require('./paths.cjs');
const { statusForCode } = require('./errors.cjs');

const TEXT_PREVIEW_MAX = 64 * 1024;
const IMAGE_PREVIEW_MAX = 16 * 1024 * 1024;
const MEDIA_PREVIEW_MAX = 256 * 1024 * 1024;
const BINARY_PREVIEW_MAX = 64 * 1024;
const MAX_CACHE_ENTRIES = 15;

const PULL_TIMEOUT_MS = 30 * 60 * 1000;
const CONTAINER_PULL_TIMEOUT_MS = 120 * 1000;
const PREVIEW_TIMEOUT_MS = 120 * 1000;

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function sendError(res, status, code, error, extra = {}) {
  const httpStatus = status || statusForCode(code, 500);
  sendJson(res, httpStatus, Object.assign({ ok: false, code: code || 'TOOL_ERROR', error: String(error || 'Error') }, extra));
}

function readBody(req, maxBytes = 1e6) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > maxBytes) {
        req.destroy();
        reject(new Error('body too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error('invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, url, rootDir) {
  if (req.method === 'GET' && url.pathname === '/') {
    const indexPath = path.join(rootDir, 'index.html');
    if (!fs.existsSync(indexPath)) {
      sendJson(res, 404, { ok: false, code: 'NOT_FOUND', error: 'index.html not found' });
      return true;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    fs.createReadStream(indexPath).pipe(res);
    return true;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') &&
      (url.pathname === '/favicon.ico' || url.pathname === '/icon.png' || url.pathname === '/build/icon.png')) {
    const iconPath = path.join(rootDir, 'build', 'icon.png');
    if (fs.existsSync(iconPath)) {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      if (req.method === 'HEAD') {
        res.end();
        return true;
      }
      fs.createReadStream(iconPath).pipe(res);
      return true;
    }
  }

  return false;
}

function createSseHub() {
  const clients = new Set();

  function broadcast(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) {
      try {
        res.write(payload);
      } catch {
        clients.delete(res);
      }
    }
  }

  function addClient(req, res, onConnect) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write('retry: 2000\n\n');
    clients.add(res);

    const send = (event, data) => {
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        clients.delete(res);
      }
    };

    if (typeof onConnect === 'function') {
      try {
        onConnect(send);
      } catch { /* ignore */ }
    }

    const ping = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(ping);
        clients.delete(res);
      }
    }, 15000);

    req.on('close', () => {
      clearInterval(ping);
      clients.delete(res);
    });
  }

  function closeAll() {
    for (const res of clients) {
      try { res.end(); } catch { /* ignore */ }
    }
    clients.clear();
  }

  return { addClient, broadcast, closeAll, clients };
}

function isProbablyUtf8(buffer) {
  for (const byte of buffer) {
    if (byte < 0x09 || (byte >= 0x0e && byte <= 0x1f) || byte === 0x7f) return false;
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return true;
  } catch {
    return false;
  }
}

function kindFromName(name) {
  const lower = String(name || '').toLowerCase();
  if (/\.plist$/i.test(lower)) {
    return { kind: 'plist', mime: 'application/x-plist' };
  }
  if (/\.(png|jpe?g|gif|webp|bmp|svg|ico|avif|heic|heif)$/i.test(lower)) {
    if (/\.png$/i.test(lower)) return { kind: 'image', mime: 'image/png' };
    if (/\.jpe?g$/i.test(lower)) return { kind: 'image', mime: 'image/jpeg' };
    if (/\.gif$/i.test(lower)) return { kind: 'image', mime: 'image/gif' };
    if (/\.webp$/i.test(lower)) return { kind: 'image', mime: 'image/webp' };
    if (/\.bmp$/i.test(lower)) return { kind: 'image', mime: 'image/bmp' };
    if (/\.ico$/i.test(lower)) return { kind: 'image', mime: 'image/x-icon' };
    if (/\.avif$/i.test(lower)) return { kind: 'image', mime: 'image/avif' };
    if (/\.heic$/i.test(lower)) return { kind: 'image', mime: 'image/heic' };
    if (/\.heif$/i.test(lower)) return { kind: 'image', mime: 'image/heif' };
    return { kind: 'image', mime: 'image/svg+xml' };
  }
  if (/\.(mp4|m4v|mov|webm|mkv|avi|3gp|3g2|ts|flv)$/i.test(lower)) {
    if (/\.webm$/i.test(lower)) return { kind: 'video', mime: 'video/webm' };
    if (/\.mov$/i.test(lower)) return { kind: 'video', mime: 'video/quicktime' };
    if (/\.mkv$/i.test(lower)) return { kind: 'video', mime: 'video/x-matroska' };
    if (/\.avi$/i.test(lower)) return { kind: 'video', mime: 'video/x-msvideo' };
    if (/\.3gp$/i.test(lower)) return { kind: 'video', mime: 'video/3gpp' };
    if (/\.3g2$/i.test(lower)) return { kind: 'video', mime: 'video/3gpp2' };
    if (/\.ts$/i.test(lower)) return { kind: 'video', mime: 'video/mp2t' };
    if (/\.flv$/i.test(lower)) return { kind: 'video', mime: 'video/x-flv' };
    return { kind: 'video', mime: 'video/mp4' };
  }
  if (/\.(mp3|wav|ogg|m4a|aac|flac)$/i.test(lower)) {
    if (/\.mp3$/i.test(lower)) return { kind: 'audio', mime: 'audio/mpeg' };
    if (/\.wav$/i.test(lower)) return { kind: 'audio', mime: 'audio/wav' };
    if (/\.ogg$/i.test(lower)) return { kind: 'audio', mime: 'audio/ogg' };
    if (/\.m4a$/i.test(lower)) return { kind: 'audio', mime: 'audio/mp4' };
    if (/\.aac$/i.test(lower)) return { kind: 'audio', mime: 'audio/aac' };
    return { kind: 'audio', mime: 'audio/flac' };
  }
  if (/\.pdf$/i.test(lower)) {
    return { kind: 'pdf', mime: 'application/pdf' };
  }
  if (/\.(docx?|xlsx?|pptx?|odt|ods|odp|rtf)$/i.test(lower)) {
    if (/\.docx$/i.test(lower)) return { kind: 'doc', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
    if (/\.doc$/i.test(lower)) return { kind: 'doc', mime: 'application/msword' };
    if (/\.xlsx$/i.test(lower)) return { kind: 'doc', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    if (/\.xls$/i.test(lower)) return { kind: 'doc', mime: 'application/vnd.ms-excel' };
    if (/\.pptx$/i.test(lower)) return { kind: 'doc', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
    if (/\.ppt$/i.test(lower)) return { kind: 'doc', mime: 'application/vnd.ms-powerpoint' };
    if (/\.odt$/i.test(lower)) return { kind: 'doc', mime: 'application/vnd.oasis.opendocument.text' };
    if (/\.ods$/i.test(lower)) return { kind: 'doc', mime: 'application/vnd.oasis.opendocument.spreadsheet' };
    if (/\.odp$/i.test(lower)) return { kind: 'doc', mime: 'application/vnd.oasis.opendocument.presentation' };
    return { kind: 'doc', mime: 'application/rtf' };
  }
  if (/\.(txt|log|ips|json|xml|csv|html?|md|ya?ml|ini|conf|properties|js|ts|cs|kt|java|py|c|cc|cpp|h|hpp|sh|gradle|toml|sql)$/i.test(lower)) {
    return { kind: 'text', mime: 'text/plain' };
  }
  return null;
}

function magicKind(buffer) {
  const buf = Buffer.from(buffer);
  if (buf.length >= 8 && buf.toString('ascii', 0, 8) === 'bplist00') {
    return { kind: 'plist', mime: 'application/x-plist' };
  }
  if (buf.length >= 8 &&
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return { kind: 'image', mime: 'image/png' };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { kind: 'image', mime: 'image/jpeg' };
  }
  if (buf.length >= 6) {
    const sig = buf.toString('ascii', 0, 6);
    if (sig === 'GIF87a' || sig === 'GIF89a') return { kind: 'image', mime: 'image/gif' };
  }
  if (buf.length >= 12 &&
      buf.toString('ascii', 0, 4) === 'RIFF' &&
      buf.toString('ascii', 8, 12) === 'WEBP') {
    return { kind: 'image', mime: 'image/webp' };
  }
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) {
    return { kind: 'image', mime: 'image/bmp' };
  }
  if (buf.length >= 5 && buf.toString('ascii', 0, 5) === '%PDF-') {
    return { kind: 'pdf', mime: 'application/pdf' };
  }
  if (buf.length >= 5 && buf.toString('ascii', 0, 5) === '{\\rtf') {
    return { kind: 'doc', mime: 'application/rtf' };
  }
  if (buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buf.toString('ascii', 8, 12);
    if (brand === 'qt  ') return { kind: 'video', mime: 'video/quicktime' };
    if (brand.startsWith('3gp')) return { kind: 'video', mime: 'video/3gpp' };
    return { kind: 'video', mime: 'video/mp4' };
  }
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    const ascii = buf.toString('ascii', 0, Math.min(buf.length, 64)).toLowerCase();
    return { kind: 'video', mime: ascii.includes('webm') ? 'video/webm' : 'video/x-matroska' };
  }
  if (buf.length >= 12 &&
      buf.toString('ascii', 0, 4) === 'RIFF' &&
      buf.toString('ascii', 8, 12) === 'AVI ') {
    return { kind: 'video', mime: 'video/x-msvideo' };
  }
  if (buf.length >= 16) {
    const head = buf.toString('utf8', 0, Math.min(buf.length, 256));
    if (/^\s*<\?xml/i.test(head) && /<plist[\s>]/i.test(head)) {
      return { kind: 'plist', mime: 'application/x-plist' };
    }
  }
  return null;
}

function hexHeader(buffer) {
  const bytes = Buffer.from(buffer).subarray(0, Math.min(buffer.length, 256));
  let out = '';
  for (let i = 0; i < bytes.length; i += 16) {
    const part = bytes.subarray(i, i + 16);
    const hex = Array.from(part, (b) => b.toString(16).padStart(2, '0')).join(' ');
    out += i.toString(16).padStart(8, '0') + '  ' + hex.padEnd(47, ' ') + '  |' +
      Array.from(part, (b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.')).join('') + '|\n';
  }
  return out.trimEnd();
}

function prunePreviewCache(maxKeep = MAX_CACHE_ENTRIES) {
  try {
    const dir = getPreviewDir();
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith('prev-'))
      .map((d) => {
        const full = path.join(dir, d.name);
        try { return { full, mtime: fs.statSync(full).mtimeMs }; } catch { return { full, mtime: 0 }; }
      })
      .sort((a, b) => b.mtime - a.mtime);
    for (const old of entries.slice(maxKeep)) {
      fs.rmSync(old.full, { recursive: true, force: true });
    }
  } catch { /* best-effort cache cleanup */ }
}

function createPreviewSession(name) {
  const dir = getPreviewDir();
  fs.mkdirSync(dir, { recursive: true });
  prunePreviewCache(MAX_CACHE_ENTRIES - 1);
  let localName = path.posix.basename(String(name || 'preview-file')) || 'preview-file';
  if (localName === '.' || localName === '..') localName = 'preview-file';
  const sessionDir = fs.mkdtempSync(path.join(dir, 'prev-'));
  const localPath = path.join(sessionDir, localName);
  const previewId = path.basename(sessionDir);
  const url = `/api/preview-file?previewId=${encodeURIComponent(previewId)}&name=${encodeURIComponent(localName)}`;
  return { sessionDir, previewId, name: localName, localPath, url };
}

function createPullSession(name) {
  const dir = getPulledDir();
  fs.mkdirSync(dir, { recursive: true });
  let localName = path.posix.basename(String(name || 'pulled-file')) || 'pulled-file';
  if (localName === '.' || localName === '..') localName = 'pulled-file';
  const sessionDir = fs.mkdtempSync(path.join(dir, 'pull-'));
  const localPath = path.join(sessionDir, localName);
  const pullId = path.basename(sessionDir);
  return { sessionDir, pullId, name: localName, localPath };
}

function convertBinaryPlist(filePath) {
  return new Promise((resolve) => {
    if (process.platform !== 'darwin') return resolve(null);
    execFile('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', filePath], { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(String(stdout || ''));
    });
  });
}

function readPrefix(filePath, maxLen) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const len = Math.min(stat.size, maxLen);
    const buf = Buffer.alloc(len);
    const bytesRead = fs.readSync(fd, buf, 0, len, 0);
    return { buffer: buf.subarray(0, bytesRead), totalSize: stat.size };
  } finally {
    fs.closeSync(fd);
  }
}

async function buildPreviewPayload(session) {
  const { localPath, name, url } = session;
  const { buffer: prefix, totalSize } = readPrefix(localPath, 4096);
  const nameKind = kindFromName(name);
  const magic = magicKind(prefix);
  const detected = magic || nameKind || (isProbablyUtf8(prefix)
    ? { kind: 'text', mime: 'text/plain' }
    : { kind: 'binary', mime: 'application/octet-stream' });

  if (detected.kind === 'image' || detected.kind === 'video' || detected.kind === 'audio' || detected.kind === 'pdf' || detected.kind === 'doc') {
    if (totalSize > MEDIA_PREVIEW_MAX) {
      return {
        ok: true,
        kind: detected.kind,
        mime: detected.mime,
        encoding: 'url',
        url: null,
        content: hexHeader(prefix),
        bytesRead: 0,
        totalSize,
        truncated: true,
      };
    }

    if (detected.kind === 'image') {
      let base64Content = null;
      let bytesRead = totalSize;
      if (totalSize <= IMAGE_PREVIEW_MAX) {
        const buf = fs.readFileSync(localPath);
        base64Content = buf.toString('base64');
        bytesRead = buf.length;
      }
      return {
        ok: true,
        kind: 'image',
        mime: detected.mime,
        encoding: base64Content !== null ? 'base64' : 'url',
        content: base64Content,
        url,
        bytesRead,
        totalSize,
        truncated: false,
      };
    }

    return {
      ok: true,
      kind: detected.kind,
      mime: detected.mime,
      encoding: 'url',
      url,
      bytesRead: totalSize,
      totalSize,
      truncated: false,
    };
  }

  if (detected.kind === 'plist') {
    if (prefix.length >= 8 && prefix.toString('ascii', 0, 8) === 'bplist00') {
      const converted = await convertBinaryPlist(localPath);
      if (converted !== null) {
        const truncated = converted.length > TEXT_PREVIEW_MAX;
        const text = truncated ? converted.slice(0, TEXT_PREVIEW_MAX) : converted;
        return {
          ok: true,
          kind: 'plist',
          mime: 'application/x-plist',
          encoding: 'utf8',
          content: text,
          url,
          bytesRead: Buffer.byteLength(text, 'utf8'),
          totalSize,
          truncated,
        };
      }
    }
    const { buffer } = readPrefix(localPath, TEXT_PREVIEW_MAX);
    const truncated = totalSize > buffer.length;
    if (isProbablyUtf8(buffer)) {
      return {
        ok: true,
        kind: 'plist',
        mime: 'application/x-plist',
        encoding: 'utf8',
        content: buffer.toString('utf8'),
        url,
        bytesRead: buffer.length,
        totalSize,
        truncated,
      };
    }
    return {
      ok: true,
      kind: 'plist',
      mime: 'application/x-plist',
      encoding: 'base64',
      content: hexHeader(buffer),
      url,
      bytesRead: buffer.length,
      totalSize,
      truncated,
    };
  }

  if (detected.kind === 'text') {
    const { buffer } = readPrefix(localPath, TEXT_PREVIEW_MAX);
    const truncated = totalSize > buffer.length;
    if (isProbablyUtf8(buffer)) {
      return {
        ok: true,
        kind: 'text',
        mime: 'text/plain',
        encoding: 'utf8',
        content: buffer.toString('utf8'),
        url,
        bytesRead: buffer.length,
        totalSize,
        truncated,
      };
    }
  }

  const { buffer } = readPrefix(localPath, BINARY_PREVIEW_MAX);
  return {
    ok: true,
    kind: 'binary',
    mime: 'application/octet-stream',
    encoding: 'base64',
    content: hexHeader(buffer),
    url,
    bytesRead: buffer.length,
    totalSize,
    truncated: totalSize > buffer.length,
  };
}

function handlePreviewFile(req, res, url) {
  const name = url.searchParams.get('name') || '';
  if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) {
    return sendError(res, 400, 'PATH_DENIED', 'Invalid file name.');
  }
  const previewId = url.searchParams.get('previewId') || '';
  if (!/^prev-[A-Za-z0-9_-]+$/.test(previewId)) {
    return sendError(res, 400, 'PATH_DENIED', 'Invalid preview identifier.');
  }
  const filePath = path.join(getPreviewDir(), previewId, name);
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return sendError(res, 404, 'NOT_FOUND', 'Preview file not found.');
  }

  const detected = kindFromName(name) || { mime: 'application/octet-stream' };
  const disposition = `inline; filename="${name.replace(/"/g, '')}"`;
  const rangeHeader = req.headers.range;
  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    const start = match[1] ? parseInt(match[1], 10) : 0;
    const end = match[2] ? Math.min(parseInt(match[2], 10), stat.size - 1) : stat.size - 1;
    if (start >= stat.size || start > end || Number.isNaN(start) || Number.isNaN(end)) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      'Content-Type': detected.mime,
      'Content-Disposition': disposition,
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Content-Length': end - start + 1,
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'Content-Type': detected.mime,
    'Content-Disposition': disposition,
    'Accept-Ranges': 'bytes',
    'Content-Length': stat.size,
  });
  fs.createReadStream(filePath).pipe(res);
}

function handleDownload(req, res, url) {
  const name = url.searchParams.get('name') || '';
  if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) {
    return sendError(res, 400, 'PATH_DENIED', 'Invalid file name.');
  }
  const pullId = url.searchParams.get('pullId') || '';
  if (!/^pull-[A-Za-z0-9_-]+$/.test(pullId)) {
    return sendError(res, 400, 'PATH_DENIED', 'Invalid pull identifier.');
  }
  const filePath = path.join(getPulledDir(), pullId, name);
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return sendError(res, 404, 'NOT_FOUND', 'File not found. Pull it from the device first.');
  }
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${name.replace(/"/g, '')}"`,
    'Content-Length': stat.size,
  });
  fs.createReadStream(filePath).pipe(res);
}

const pullJobs = new Map();

function createPullJob({ pullId, deviceId, platform, localPath, name, sessionDir }) {
  const job = {
    pullId,
    deviceId: deviceId || null,
    platform: platform || null,
    state: 'running',
    percent: 0,
    bytes: 0,
    total: 0,
    localPath,
    name,
    sessionDir: sessionDir || null,
    error: null,
    code: null,
    cancel: null,
    createdAt: Date.now(),
  };
  pullJobs.set(pullId, job);
  if (pullJobs.size > 100) {
    for (const [id, item] of pullJobs.entries()) {
      if (item.state !== 'running' && Date.now() - item.createdAt > 60 * 60 * 1000) {
        pullJobs.delete(id);
      }
    }
  }
  return job;
}

function getPullJob(pullId) {
  return pullJobs.get(pullId) || null;
}

function serializePullJob(job) {
  if (!job) return null;
  return {
    ok: true,
    pullId: job.pullId,
    state: job.state,
    percent: job.percent,
    bytes: job.bytes,
    total: job.total,
    localPath: job.localPath,
    name: job.name,
    error: job.error,
    code: job.code,
  };
}

function parseProgressChunk(chunk) {
  const text = String(chunk || '');
  const matches = text.match(/(\d{1,3}(?:\.\d+)?)\s*%/g);
  if (!matches || !matches.length) return null;
  const last = matches[matches.length - 1];
  const pct = Math.max(0, Math.min(100, Math.round(parseFloat(last))));
  return { percent: pct };
}

function checkDiskSpace(targetDir, minFreeBytes = 64 * 1024 * 1024) {
  try {
    if (typeof fs.statfsSync !== 'function') return { ok: true, availableBytes: null };
    const st = fs.statfsSync(targetDir);
    const avail = Number(st.bavail) * Number(st.bsize);
    if (Number.isFinite(avail) && avail < minFreeBytes) {
      return { ok: false, availableBytes: avail };
    }
    return { ok: true, availableBytes: avail };
  } catch {
    return { ok: true, availableBytes: null };
  }
}

module.exports = {
  sendJson,
  sendError,
  readBody,
  serveStatic,
  createSseHub,
  kindFromName,
  magicKind,
  hexHeader,
  isProbablyUtf8,
  createPreviewSession,
  createPullSession,
  buildPreviewPayload,
  handlePreviewFile,
  handleDownload,
  prunePreviewCache,
  createPullJob,
  getPullJob,
  serializePullJob,
  parseProgressChunk,
  checkDiskSpace,
  PULL_TIMEOUT_MS,
  CONTAINER_PULL_TIMEOUT_MS,
  PREVIEW_TIMEOUT_MS,
  TEXT_PREVIEW_MAX,
  IMAGE_PREVIEW_MAX,
  MEDIA_PREVIEW_MAX,
  BINARY_PREVIEW_MAX,
  MAX_CACHE_ENTRIES,
};
