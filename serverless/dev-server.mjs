#!/usr/bin/env node
/* Local HTTP wrapper for netease-api.mjs; mirrors the Netlify/Worker request/response contract. */
import http from 'node:http';
import { handleRequest } from './netease-api.mjs';

const port = Number(process.env.PORT || 8787);
const env = {
  ...process.env,
  ECHOS_SESSION_SECRET: process.env.ECHOS_SESSION_SECRET || '',
  ECHOS_ALLOW_ORIGIN: process.env.ECHOS_ALLOW_ORIGIN || '*',
};

const server = http.createServer(async (req, res) => {
  try {
    const url = `http://127.0.0.1:${port}${req.url || '/'}`;
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (Array.isArray(value)) for (const v of value) headers.append(name, v);
      else if (value != null) headers.set(name, value);
    }
    let body = null;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      body = Buffer.concat(chunks);
    }
    const request = new Request(url, { method: req.method, headers, body });
    const response = await handleRequest(request, env);
    res.statusCode = response.status;
    response.headers.forEach((value, name) => res.setHeader(name, value));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (err) {
    console.error('[dev-server] request failed', err);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'dev_server_error' }));
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`echos online-auth dev server on http://127.0.0.1:${port}`);
  console.log(`health: http://127.0.0.1:${port}/api/health`);
});
