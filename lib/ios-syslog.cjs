'use strict';

const path = require('path');
const { spawnTool, HOST_RE, mapToolError } = require('./ios-tool.cjs');

const RING_MAX = 20000;

const state = {
  child: null,
  running: false,
  udid: null,
  filters: null,
  startedAt: null,
  buffer: [],
  partial: '',
  stopping: false,
  restarting: false,
  clients: new Set(),
  broadcaster: null,
};

function setBroadcaster(fn) {
  state.broadcaster = typeof fn === 'function' ? fn : null;
}

function broadcast(event, data) {
  if (state.broadcaster) {
    state.broadcaster(event, data);
  }
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of state.clients) {
    try { res.write(payload); } catch { state.clients.delete(res); }
  }
}

function toList(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map((v) => String(v).trim()).filter(Boolean);
  return String(val).split(',').map((v) => v.trim()).filter(Boolean);
}

function normalizeLogLine(rawLine) {
  const trimmed = rawLine.replace(/\r$/, '');
  if (!trimmed) return null;
  try {
    const obj = JSON.parse(trimmed);
    const processName = obj.process || obj.processName || obj.sender ||
      (obj.filename ? path.posix.basename(String(obj.filename)) : '');
    const subsystem = obj.subsystem || (obj.label && obj.label.subsystem) || '';
    const category = obj.category || (obj.label && obj.label.category) || '';
    const message = obj.message !== undefined ? String(obj.message) : (obj.eventMessage || trimmed);
    const t = obj.timestamp || obj.time || obj.t || new Date().toISOString();
    return {
      t: trimmed,
      ts: t,
      process: processName,
      pid: obj.pid !== undefined ? Number(obj.pid) : null,
      level: obj.level || obj.messageType || 'Default',
      subsystem,
      category,
      message,
    };
  } catch {
    return {
      t: trimmed,
      ts: new Date().toISOString(),
      process: '',
      pid: null,
      level: 'Default',
      subsystem: '',
      category: '',
      message: trimmed,
    };
  }
}

function pushLine(rawLine) {
  const record = normalizeLogLine(rawLine);
  if (!record) return;
  state.buffer.push(record);
  if (state.buffer.length > RING_MAX) state.buffer.shift();
  broadcast('line', record);
}

function stop() {
  const child = state.child;
  if (!child) return Promise.resolve({ ok: true, running: false });
  return new Promise((resolve) => {
    state.stopping = true;
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve({ ok: true, running: false });
    };
    const killTimer = setTimeout(() => {
      if (state.child === child) {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
      done();
    }, 2000);
    child.once('close', () => {
      clearTimeout(killTimer);
      done();
    });
    try { child.kill('SIGTERM'); } catch {
      clearTimeout(killTimer);
      done();
    }
  });
}

function buildSyslogArgv(opts) {
  const argv = ['syslog', 'live', '--format', 'json'];
  if (opts.process && String(opts.process).trim()) {
    argv.push('-pn', String(opts.process).trim());
  }
  for (const s of toList(opts.subsystems)) argv.push('-s', s);
  for (const c of toList(opts.categories)) argv.push('-c', c);
  for (const m of toList(opts.matches)) argv.push('-mi', m);
  for (const v of toList(opts.invert)) argv.push('-v', v);
  if (opts.noDebug) argv.push('--no-debug');
  return argv;
}

async function start(opts = {}) {
  const udid = String(opts.udid || '').trim();
  if (!udid || !HOST_RE.test(udid)) {
    return { ok: false, code: 'INVALID_INPUT', status: 400, error: 'Valid udid is required.' };
  }

  if (state.child) {
    state.restarting = true;
    try {
      await stop();
    } finally {
      state.restarting = false;
    }
  }

  const processName = opts.process !== undefined ? opts.process : opts.processName;
  const filters = {
    preset: opts.preset || 'all',
    tags: toList(opts.tags),
    process: processName ? String(processName).trim() : '',
    subsystems: toList(opts.subsystems),
    categories: toList(opts.categories),
    matches: toList(opts.matches),
    invert: toList(opts.invert),
    noDebug: Boolean(opts.noDebug),
  };

  const argv = buildSyslogArgv(filters);
  let child;
  try {
    child = await spawnTool(argv, { udid });
  } catch (err) {
    return {
      ok: false,
      code: err.code === 'TOOL_MISSING' ? 'TOOL_MISSING' : 'TOOL_ERROR',
      status: err.code === 'TOOL_MISSING' ? 503 : 500,
      error: String(err.message || err),
    };
  }

  state.child = child;
  state.running = true;
  state.udid = udid;
  state.filters = filters;
  state.startedAt = Date.now();
  state.partial = '';
  state.stopping = false;

  let stderrBuf = '';
  child.stdout.on('data', (d) => {
    const text = state.partial + d.toString();
    const lines = text.split('\n');
    state.partial = lines.pop();
    for (const line of lines) pushLine(line);
  });

  child.stderr.on('data', (d) => {
    stderrBuf += d.toString();
  });

  child.on('error', (err) => {
    const msg = String(err.message || err);
    broadcast('status', { state: 'error', message: msg });
    state.running = false;
    state.child = null;
  });

  child.on('close', (code) => {
    if (state.partial) {
      pushLine(state.partial);
      state.partial = '';
    }
    const wasRunning = state.running;
    const deliberate = state.stopping;
    const restarting = state.restarting;
    if (state.child === child) {
      state.running = false;
      state.child = null;
      state.stopping = false;
    }
    if (wasRunning && !restarting) {
      if (deliberate || code === 0) {
        broadcast('status', { state: 'stopped', code: code === null ? 0 : code });
      } else {
        const mapped = mapToolError(stderrBuf, code);
        broadcast('status', {
          state: 'error',
          code: mapped ? mapped.code : 'SYSLOG_EXITED',
          message: mapped ? mapped.message : (stderrBuf.trim() || `syslog exited with code ${code}`),
        });
      }
    }
  });

  broadcast('status', { state: 'started', filters });
  return { ok: true, running: true, filters };
}

function clear() {
  state.buffer = [];
  broadcast('cleared', {});
  return { ok: true };
}

function addClient(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write('retry: 2000\n\n');
  state.clients.add(res);
  const send = (event, data) => {
    try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); }
    catch { state.clients.delete(res); }
  };
  send('init', {
    running: state.running,
    filters: state.filters,
    lineCount: state.buffer.length,
    startedAt: state.startedAt,
    platform: 'ios',
  });
  if (state.buffer.length) send('backlog', state.buffer);
  const ping = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { clearInterval(ping); state.clients.delete(res); }
  }, 15000);
  req.on('close', () => {
    clearInterval(ping);
    state.clients.delete(res);
  });
}

function getState() {
  return {
    running: state.running,
    udid: state.udid,
    filters: state.filters,
    lineCount: state.buffer.length,
    startedAt: state.startedAt,
    buffer: state.buffer,
    platform: 'ios',
  };
}

module.exports = {
  setBroadcaster,
  start,
  stop,
  clear,
  addClient,
  getState,
};
