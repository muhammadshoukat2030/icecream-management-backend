'use strict';

const crypto = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcrypt');
const auth = require('../authController');
const users = require('../adminSchema');
const { store } = require('./storage');
const { check, decode, BackupError, CHUNK, MAX_FILE, identity, digest } = require('./archive');
const service = require('./service');

const uploads = () => mongoose.connection.db.collection('_frostyUpload');
function respond(fn) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const result = await fn(req, res);
      if (!res.headersSent) res.json(result);
    } catch (err) {
      if (res.headersSent) return;
      if (err instanceof BackupError) return res.status(err.status).json({ message: err.message });
      if (err.code === 11000) {
        const index=/index: ([A-Za-z0-9_.-]+) dup key/.exec(err.message)?.[1] || 'unknown';
        const name=/collection: [^ ]+?\.([A-Za-z0-9_.-]+) index:/.exec(err.message)?.[1] || 'unknown';
        return res.status(409).json({message:'R4 duplicate key in '+name+' / '+index+' during '+req.route.path+'. Check the deployment and index.'});
      }
      console.error('Backup request failed', req.route.path, err.name, err.code || err.$metadata?.httpStatusCode || '');
      const msg = err.code === 20 ? 'Backups require a MongoDB replica set or Atlas cluster.' :
        'Backup operation failed. Check storage, database access and available space. Refresh status before retrying.';
      res.status(503).json({ message: msg });
    }
  };
}
function adminOnly(req, res, next) {
  if (req.user?.role !== 'admin' || req.get('X-Frosty-Backup') !== '1') {
    return res.status(403).json({ message: 'Use the administrator backup panel.' });
  }
  next();
}
async function confirmAdmin(req) {
  const { password } = req.body || {};
  check(typeof password === 'string' && password.length && password.length <= 512,
    'Enter the current admin password.', 403);
  const id = 'password-' + req.user._id;
  const col = service.control(), now = new Date();
  const state = await col.findOneAndUpdate({ _id: id }, [
    { $set: {
      attempts: { $cond: [{ $gt: ['$reset', now] }, { $add: ['$attempts', 1] }, 1] },
      reset: { $cond: [{ $gt: ['$reset', now] }, '$reset', new Date(+now + 60000)] }
    } }
  ], { upsert: true, returnDocument: 'after' });
  check(state.attempts <= 5, 'Too many attempts. Wait one minute.', 429);
  const user = await users.findById(req.user._id).select('+password');
  check(user?.role === 'admin' && await bcrypt.compare(password, user.password), 'Incorrect admin password.', 403);
  await col.deleteOne({ _id: id });
}
function cronSecret(req) {
  const secret = process.env.CRON_SECRET || '';
  const expected = Buffer.from('Bearer ' + secret), actual = Buffer.from(req.get('Authorization') || '');
  check(secret.length >= 24 && actual.length === expected.length && crypto.timingSafeEqual(actual, expected),
    'Scheduler authorization required.', 401);
}

// Browser transfers use small chunks, including on Vercel. Staging rows contain
// ciphertext only, scoped to one admin. A TTL index cleans up interrupted uploads.
// A device transfer is temporary ciphertext, never a permanent backup in MongoDB.
// Scope both the manifest and its chunks to the authenticated admin. Only issue
// identifiers chosen by the server. No client path or Drive token is needed.
const deviceId = id => typeof id === 'string' && /^local-[a-f0-9]{32}$/.test(id);
const ttl = () => new Date(Date.now() + 30 * 60000);
function prefixFor(req, id) {
  check(deviceId(id), 'Invalid device transfer.');
  return 'device:' + identity().site + ':' + req.user._id + ':' + id;
}
async function removeTransfer(req, id) {
  const prefix = prefixFor(req, id);
  await uploads().deleteMany({ batch:prefix });
  return { cleared:true };
}
async function devicePart(req, entry, index) {
  check(Number.isSafeInteger(index) && index >= 0 && index < entry.parts, 'Invalid part.');
  const row = await uploads().findOne({ _id:prefixFor(req,entry.id) + ':' + index, expires:{$gt:new Date()} },
    { promoteBuffers:true });
  check(row?.bytes, 'Backup transfer expired. Start again.', 410);
  return row.bytes;
}
async function getEntry(req, id, kind) {
  const entry = await uploads().findOne({ _id:prefixFor(req,id), expires:{$gt:new Date()} });
  check(entry && (!kind || entry.kind === kind), 'Transfer expired or unavailable. Open the backup again.', 410);
  return entry;
}
async function readImport(req, id) {
  const entry = await getEntry(req, id, 'import'), parts = [];
  for (let i = 0; i < entry.parts; i++) parts.push(await devicePart(req,entry,i));
  const file = Buffer.concat(parts);
  check(file.length === entry.size && digest(file) === entry.hash, 'Incomplete transfer. Upload the backup again.', 409);
  return file;
}
async function stageDevice(req, kind, snapshot, source = null) {
  const { file, groups, created, hash, ...extra } = snapshot;
  const id = 'local-' + crypto.randomBytes(16).toString('hex');
  const batch = prefixFor(req,id), expires = ttl(), size = file.length;
  const parts = Math.ceil(size / CHUNK), col = uploads();
  await col.createIndex({ expires:1 }, { expireAfterSeconds:0 });
  try {
    for (let i=0; i<parts; i++) {
      await col.insertOne({ _id:batch + ':' + i, batch, expires, bytes:file.subarray(i*CHUNK,(i+1)*CHUNK) });
    }
    await col.insertOne({ _id:batch, batch, id, expires, size, parts, kind, hash, source, ...extra });
  } catch (err) {
    await removeTransfer(req,id).catch(() => {});
    throw err;
  }
  return { id, kind, size, chunk:CHUNK, groups, created, expires, ...(kind === 'safety' ? {} : { hash }) };
}
async function createDevice(req) {
  const { site } = identity();
  const { kind, groups, revision, source, owner, site:clientSite } = req.body || {};
  check(owner === String(req.user._id) && site === clientSite, 'Account changed. Reload Settings.', 409);
  check(['manual','scheduled','safety'].includes(kind), 'Invalid backup type.');
  if (kind === 'safety') await getEntry(req,source,'import');
  const snapshot = await service.deviceSnapshot(groups,kind,revision);
  return stageDevice(req,kind,snapshot,kind === 'safety' ? source : null);
}
async function stage(req) {
  const device = req.query.device === '1';
  if (device) identity();
  else store();
  const { upload, index, total } = req.params;
  const i = Number(index), n = Number(total);
  check(/^[a-f0-9]{32}$/.test(upload) && Number.isInteger(i) && i >= 0 && i < n &&
    Number.isInteger(n) && n <= Math.ceil(MAX_FILE / CHUNK) && Buffer.isBuffer(req.body) &&
    req.body.length > 0 && req.body.length <= CHUNK && (i === n-1 || req.body.length === CHUNK),
    'Invalid backup part.');
  const col = uploads();
  const prefix = (device ? 'file-' : '') + String(req.user._id) + '-' + upload + '-';
  const keys = Array.from({ length: n }, (_, k) => prefix + k);
  if (i === 0) await col.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  await col.replaceOne({ _id: keys[i] }, { _id: keys[i], bytes: req.body,
    expires: new Date(Date.now() + 3600000) }, { upsert: true });
  if (i !== n-1) return { received: i };
  try {
    const parts = [];
    for (const key of keys) {
      const part = await col.findOne({ _id: key }, { promoteBuffers: true });
      check(part?.bytes && part.expires > new Date(), 'Incomplete upload. Choose the file again.');
      parts.push(part.bytes);
    }
    const file = Buffer.concat(parts);
    const archive = await decode(file);
    if (device) return await stageDevice(req,'import',{ file, groups:archive.meta.groups,
      created:archive.meta.created, hash:archive.fingerprint });
    return await store().save(file, 'import', archive.meta.groups);
  } finally {
    await col.deleteMany({ _id: { $in: keys } }).catch(() => {});
  }
}
module.exports = function register(app) {
  const admin = [auth.protect, adminOnly];
  app.get('/backups/generation', auth.protect, respond(async () => ({
    generation: process.env.BACKUP_KEY ? await service.generation() : 'initial',
    enabled: Boolean(process.env.BACKUP_KEY)
  })));
  app.get('/backups/health', ...admin, respond(async req => ({
    restoreBuild:service.restoreBuild,
    configured: Boolean(process.env.BACKUP_KEY),
    serverStorage: Boolean(process.env.BACKUP_BUCKET || process.env.BACKUP_DRIVE_FOLDER ||
      (!process.env.VERCEL && process.env.BACKUP_DIR)),
    device: process.env.BACKUP_KEY ? { site:identity().site, owner:String(req.user._id), chunk:CHUNK, max:MAX_FILE } : null,
    schedule: process.env.BACKUP_KEY ? await service.schedule() : null
  })));
  app.get('/backups', ...admin, respond(async (req) => {
    const storage = store();
    const [rows, schedule] = await Promise.all([storage.list(), service.schedule()]);
    const page = Math.floor(Number(req.query.page ?? 0));
    check(Number.isSafeInteger(page) && page >= 0, 'Invalid page.');
    return { rows: rows.slice(page * 10, page * 10 + 10), total: rows.length,
      last: rows.find(r => r.kind === 'manual' || r.kind === 'scheduled') || null,
      schedule, storage: storage.label, chunk: CHUNK, max: MAX_FILE };
  }));
  app.post('/backups/device', ...admin, respond(createDevice));
  app.delete('/backups/device/:id', ...admin, respond(req => removeTransfer(req,req.params.id)));
  app.post('/backups', ...admin, respond(req => service.create(req.body?.groups)));
  app.put('/backups/schedule', ...admin, respond(req => {
    check(req.is('application/json') && req.body, 'JSON required.');
    return service.setSchedule(req.body || {});
  }));
  app.get('/backups/:id/preview', ...admin, respond(async req => service.preview(req.params.id,
    deviceId(req.params.id) ? await readImport(req,req.params.id) : undefined)));
  app.get('/backups/:id/part/:index', ...admin, respond(async (req, res) => {
    const index = Number(req.params.index);
    if (deviceId(req.params.id)) {
      const entry = await getEntry(req,req.params.id);
      const bytes = await devicePart(req,entry,index);
      return res.set('X-Content-Type-Options','nosniff').type('application/octet-stream').send(bytes);
    }
    const storage = store();
    const { size } = await storage.info(req.params.id);
    check(Number.isInteger(index) && index >= 0 && index * CHUNK < size, 'Invalid part.');
    const bytes = await storage.read(req.params.id, index * CHUNK, Math.min(size, (index + 1) * CHUNK) - 1);
    res.set('X-Content-Type-Options', 'nosniff').type('application/octet-stream').send(bytes);
  }));
  app.post('/backups/import/:upload/:index/:total', ...admin,
    express.raw({ type: 'application/octet-stream', limit: CHUNK, inflate: false }), respond(stage));
  app.post('/backups/:id/restore', ...admin, respond(async req => {
    check(req.is('application/json') && req.body, 'JSON required.');
    await confirmAdmin(req);
    const id = req.params.id;
    if (!deviceId(id)) return service.restore({ ...req.body, id }, req.user._id);
    const proof = req.body.safety || {};
    const safety = await getEntry(req,proof.id,'safety');
    check(safety.source === id && typeof proof.hash === 'string' && proof.hash === safety.hash,
      'Verify the saved safety copy before restoring.', 409);
    const file = await readImport(req,id);
    const result = await service.restore({ ...req.body, id }, req.user._id, { file, safety });
    await Promise.allSettled([removeTransfer(req,id),removeTransfer(req,safety.id)]);
    return result;
  }));
  app.get('/backups/cron', respond(req => { cronSecret(req); return service.tick(); }));
  app.use(service.trackWrite);
};
