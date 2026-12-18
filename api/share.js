import { randomBytes } from 'node:crypto';
import { get, put } from '@vercel/blob';

const MAX_BYTES = 2_000_000;
const MAX_TITLE = 500;
const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const recentCreates = new Map();

function respond(res, status, body, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  res.end(JSON.stringify(body));
}

function rateLimited(req) {
  const now = Date.now();
  for (const [key, timestamps] of recentCreates) {
    const live = timestamps.filter(time => now - time < 60 * 60 * 1000);
    if (live.length) recentCreates.set(key, live);
    else recentCreates.delete(key);
  }
  const address = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  if (!recentCreates.has(address) && recentCreates.size >= 5000) return true;
  const timestamps = recentCreates.get(address) || [];
  if (timestamps.length >= 20) return true;
  timestamps.push(now);
  recentCreates.set(address, timestamps);
  return false;
}

async function readBody(req) {
  if (req.body !== undefined) return req.body;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BYTES + 8192) throw Object.assign(new Error('Request too large'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
}

export default async function handler(req, res) {
  if (req.method === 'POST') {
    if (rateLimited(req)) return respond(res, 429, { error: 'Too many previews created. Try again later.' }, { 'Retry-After': '3600' });
    let data;
    try { data = await readBody(req); }
    catch (error) { return respond(res, error.status || 400, { error: error.status === 413 ? 'Preview is too large.' : 'Invalid request.' }); }
    if (!data || typeof data.title !== 'string' || typeof data.content !== 'string') return respond(res, 400, { error: 'A title and document content are required.' });
    const title = data.title.trim().slice(0, MAX_TITLE) || 'Untitled document';
    const content = data.content;
    if (Buffer.byteLength(JSON.stringify({ v: 1, title, content })) > MAX_BYTES) return respond(res, 413, { error: 'This document is too large to share.' });
    const id = randomBytes(16).toString('base64url');
    try {
      await put(`markdesk-shares/${id}.json`, JSON.stringify({ v: 1, title, content }), {
        access: 'public',
        addRandomSuffix: false,
        contentType: 'application/json; charset=utf-8',
        cacheControlMaxAge: 60,
        ttlDays: 365,
      });
      return respond(res, 201, { id, expiresInDays: 365 });
    } catch (error) {
      console.error('MarkDesk share storage error:', error?.message || error);
      return respond(res, 503, { error: 'Sharing is temporarily unavailable. Please try again later.' });
    }
  }

  if (req.method === 'GET') {
    const id = String(req.query?.id || new URL(req.url, 'http://localhost').searchParams.get('id') || '');
    if (!ID_PATTERN.test(id)) return respond(res, 400, { error: 'Invalid preview link.' });
    try {
      const blob = await get(`markdesk-shares/${id}.json`, { access: 'public', useCache: true });
      if (!blob || blob.statusCode !== 200) return respond(res, 404, { error: 'This preview link has expired or does not exist.' });
      const chunks = [];
      let size = 0;
      const reader = blob.stream.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BYTES) { await reader.cancel(); return respond(res, 500, { error: 'Stored preview is invalid.' }); }
        chunks.push(Buffer.from(value));
      }
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (data?.v !== 1 || typeof data.title !== 'string' || typeof data.content !== 'string') return respond(res, 500, { error: 'Stored preview is invalid.' });
      return respond(res, 200, { title: data.title, content: data.content }, { 'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=3600' });
    } catch (error) {
      if (error?.name === 'BlobNotFoundError') return respond(res, 404, { error: 'This preview link has expired or does not exist.' });
      console.error('MarkDesk share retrieval error:', error?.message || error);
      return respond(res, 503, { error: 'Could not load this preview right now.' });
    }
  }

  res.setHeader('Allow', 'GET, POST');
  return respond(res, 405, { error: 'Method not allowed.' });
}
