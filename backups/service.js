'use strict';

const mongoose = require('mongoose');
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { store } = require('./storage');
const { all, names, selection, collection, readData, encode, decode, digest, asDoc,
  check, BackupError, countRows, identity } = require('./archive');

const db = () => mongoose.connection.db;
const control = () => db().collection('_frostyBackup');
const transactionOptions = { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' },
  readPreference: 'primary', maxCommitTimeMS: 15000 };
const defaults = { frequency: 'off', time: '02:00', days: 30 };
const gateId = 'access';
const available = () => ({ $or: [{ until: { $exists: false } }, { until: { $lte: new Date() } }] });
const busy = 'The business is saving changes or restoring data. Retry in a moment.';
const generation = async () => (await control().findOne({ _id: gateId }))?.generation || 'initial';
const revisionOf = gate => (gate?.generation || 'initial') + '-' + (gate?.revision || 0);
const leaseEnd = () => new Date(Date.now() + 10 * 60000);

// Existing endpoints may perform several separate writes per invoice. Register
// each in-flight mutation in MongoDB so replicas of the API see the same fence.
// Concurrent sales can continue. Normal backups never lock out sales.
async function trackWrite(req, res, next) {
  if (!process.env.BACKUP_KEY ||
      (['GET', 'HEAD'].includes(req.method) && !/^\/company-settings\/?$/i.test(req.path)) ||
      req.method === 'OPTIONS') return next();
  const id = randomUUID();
  try {
    const entry = await control().findOneAndUpdate({ _id: gateId, ...available() }, [
      { $set: {
        revision: { $add: [{ $ifNull: ['$revision', 0] }, ['GET','HEAD'].includes(req.method) ? 0 : 1] },
        writers: { $concatArrays: [
        { $filter: { input: { $ifNull: ['$writers', []] }, as: 'w', cond: { $gt: ['$$w.until', '$$NOW'] } } },
        [{ id, until: leaseEnd() }]
      ] } } }
    ], { upsert: true, returnDocument: 'after' });
    const release = () => control().updateOne({ _id: gateId }, { $pull: { writers: { id } } })
      .catch(() => console.warn('Backup write marker will expire automatically.'));
    // A disconnected client can leave an active handler. Its marker expires instead.
    res.once('finish', release);
    const fromQueue = req.get('X-Frosty-Generation');
    if (fromQueue && fromQueue !== (entry.generation || 'initial')) {
      return res.status(412).json({ message: 'Data was restored. Keep this offline change for review.',
        generation: entry.generation || 'initial' });
    }
    return next();
  } catch (error) {
    return res.status(503).json({ message: error.code === 11000 ? busy : 'Unable to confirm write availability. Retry shortly.' });
  }
}

async function transaction(fn) {
  const session = await mongoose.startSession();
  try { return await session.withTransaction(() => fn(session), transactionOptions); }
  finally { await session.endSession(); }
}

async function snapshot(selected, owner) {
  for (let attempts = 0; attempts < 12; attempts++) {
    const result = await transaction(async session => {
      const gate = await control().findOne({ _id: gateId }, { session });
      if (owner) check(gate?.owner === owner && gate.until > new Date(), 'Restore lock expired.', 409);
      else if (gate?.until > new Date() || gate?.writers?.some(w => w.until > new Date())) return null;
      return { created: new Date(), revision: revisionOf(gate), data: await readData(db(), session, selected) };
    });
    if (result) return result;
    await wait(200);
  }
  throw new BackupError(busy, 409);
}

async function persist(storage, snap, selected, kind) {
  const bytes = await encode(snap.data, selected, snap.created);
  return storage.save(bytes, kind, selected);
}
function checkScheduledAdmin(snap, kind) {
  if (kind === 'scheduled') {
    check(snap.data.users.some(raw => asDoc(raw).role === 'admin'),
      'No administrator was found. Scheduled backup and expiration paused.', 409);
  }
}
async function create(groups, kind = 'manual') {
  const selected = selection(groups), storage = store();
  const snap = await snapshot(selected);
  checkScheduledAdmin(snap, kind);
  return persist(storage, snap, selected, kind);
}

async function withRestoreLock(revision, fn) {
  const owner = randomUUID();
  try {
    await control().updateOne({ _id: gateId, ...available(),
      writers: { $not: { $elemMatch: { until: { $gt: new Date() } } } } },
    { $set: { owner, until: leaseEnd() } }, { upsert: true, writeConcern: { w: 'majority' } });
  } catch (err) {
    if (err.code === 11000) throw new BackupError(busy, 409);
    throw err;
  }
  try {
    const gate = await control().findOne({ _id: gateId, owner });
    check(gate && revisionOf(gate) === revision,
      'The live data may have changed. Close this preview and review the backup again.', 409);
    return await fn(owner);
  } finally {
    await control().updateOne({ _id: gateId, owner }, { $unset: { owner: '', until: '' } })
      .catch(() => console.warn('Restore lock will expire automatically.'));
  }
}

// Only fill holes when ALL remaining rows in the chosen group are identical
// to the archive. Never merge incompatible versions of stock or balances.
function missingOnly(current, archived, selected) {
  const result = {};
  let n = 0;
  for (const key of names(selected)) {
    const existing = new Set(current[key].map(digest));
    result[key] = archived[key].filter(row => !existing.delete(digest(row)));
    if (key==='company' && existing.size) throw new BackupError('Company details differ. Uncheck Company details and bill templates to keep current settings, or restore settings separately with Replace selected groups.',409);
    check(existing.size === 0, 'New or changed records exist in ' + key +
      '. Missing-only recovery cannot safely merge these versions. Review a separate recovery database.', 409);
    n += result[key].length;
  }
  check(n, 'All selected records already match the backup.', 409);
  return result;
}
async function insertRows(dest, session, key, rows) {
  const target = collection(dest, key);
  for (let i = 0; i < rows.length; i += 250) {
    try {
      await target.insertMany(rows.slice(i, i + 250).map(asDoc), { session, ordered: true });
    } catch (err) {
      if (err.code !== 11000) throw err;
      // Report the index and location only. Duplicate values may contain private data.
      const failure = err.writeErrors?.[0];
      const fields = Object.keys(err.keyPattern || failure?.err?.keyPattern || {});
      const index = /index: ([A-Za-z0-9_.-]+) dup key/.exec(err.message)?.[1];
      const label = fields.length ? fields.join(', ') : index || 'unknown';
      const position = Number.isInteger(failure?.index) ? ', archive row ' + (i + failure.index + 1) : '';
      throw new BackupError('Restore canceled. Duplicate key in ' + target.collectionName +
        ' (unique index or field: ' + label + position + '). No restore changes committed. ' +
        'Keep the original backup. Check this index before retrying.', 409);
    }
  }
}
// Browser transfers use the same snapshot and archive format as cloud backups.
// A safety copy is bound to the preview and to the exact business records read.
function businessHash(data) {
  return digest(JSON.stringify(names(all.filter(g => g !== 'accounts')).map(key => data[key].map(digest).sort())));
}
async function deviceSnapshot(groups, kind, expectedRevision) {
  identity();
  const selected = kind === 'manual' ? selection(groups) : all;
  const snap = await snapshot(selected);
  checkScheduledAdmin(snap, kind);
  if (kind === 'safety') {
    check(snap.revision === expectedRevision, 'Data changed. Reopen the backup preview.', 409);
  }
  const file = await encode(snap.data, selected, snap.created);
  const verified = await decode(file);
  return { file, groups:selected, created:snap.created, hash:verified.fingerprint,
    ...(kind === 'safety' ? { revision:snap.revision, businessHash:businessHash(snap.data) } : {}) };
}

// Read-only preview for the app's scalar unique indexes. MongoDB is still
// authoritative for multikey, custom partial, and locale-specific indexes.
async function findConflict(target, rows) {
  if (rows.length < 2) return;
  let indexes;
  try { indexes=await target.listIndexes().toArray(); }
  catch (err) {
    if ([13,26].includes(err.code)) return;
    throw err;
  }
  for (const index of indexes) {
    if (!index.unique || index.collation && index.collation.locale !== 'simple') continue;
    const fields=Object.keys(index.key);
    const partial=Object.entries(index.partialFilterExpression || {});
    if (fields.some(k=>k.includes('.')) ||
        partial.some(([k,v])=>k.includes('.') || !v || v.$exists!==true || Object.keys(v).length!==1)) continue;
    const seen=new Map();
    for (let i=0;i<rows.length;i++) {
      const row=asDoc(rows[i]);
      if (partial.some(([key])=>!Object.hasOwn(row,key))) continue;
      if (index.sparse && fields.every(k=>!Object.hasOwn(row,k))) continue;
      const values=fields.map(k=>Object.hasOwn(row,k)?row[k]:null);
      if (values.some(v=>v!==null && !['string','boolean','number'].includes(typeof v)
        && !['Int32','Double'].includes(v?._bsontype))) continue;
      const token=JSON.stringify(values.map(v=>v?._bsontype ? Number(v) : v));
      if (seen.has(token)) return target.collectionName+' / '+index.name+
        ' (archive rows '+seen.get(token)+' and '+(i+1)+')';
      seen.set(token,i+1);
    }
  }
}
// Only conflicting salesman contacts may be edited, by archive position.
function emailConflicts(rows=[]) {
  const buckets=new Map();
  rows.forEach((raw,index)=>{
    const d=asDoc(raw);
    const email=typeof d.email==='string'?d.email:'';
    const key=email.trim().toLowerCase();
    if (!buckets.has(key)) buckets.set(key,[]);
    buckets.get(key).push({row:index+1,name:String(d.name||''),id:String(d.id??''),email});
  });
  return [...buckets.values()].filter(group=>group.length>1).flat();
}
function applyEmails(rows, changes, current=[]) {
  check(Array.isArray(changes),'Invalid email corrections.');
  const allowed=new Set(emailConflicts(rows).map(item=>item.row));
  for (const change of changes) {
    check(change && allowed.delete(change.row) && typeof change.email==='string' &&
      change.email.length<=254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(change.email),
      'Only conflicting salesman rows can receive a new valid email.',409);
    const doc=asDoc(rows[change.row-1]);
    doc.email=change.email;
    rows[change.row-1]=mongoose.mongo.BSON.serialize(doc);
  }
  // Reserve all existing addresses. Prefer the exact matching live record
  // when deciding who retains a shared contact. Only change archive copies.
  const conflicts=emailConflicts(rows);
  if (!conflicts.length) return 0;
  const live=new Set(current.map(digest));
  const normalize=email=>typeof email==='string'?email.trim().toLowerCase():'';
  const reserved=new Set(rows.map(raw=>normalize(asDoc(raw).email)));
  const assigned=new Set();
  conflicts.sort((a,b)=>Number(live.has(digest(rows[b.row-1])))-Number(live.has(digest(rows[a.row-1]))));
  let count=0;
  for (const item of conflicts) {
    const key=normalize(item.email);
    const i=item.row-1;
    const identical=live.has(digest(rows[i]));
    if (!assigned.has(key) && (key || identical)) { assigned.add(key); continue; }
    const doc=asDoc(rows[i]);
    const base='salesman-'+digest(rows[i]).slice(0,24);
    let suffix=0;
    do { doc.email=base+'-'+(++suffix)+'@restore.invalid'; } while(reserved.has(doc.email));
    reserved.add(doc.email);
    rows[i]=mongoose.mongo.BSON.serialize(doc);
    count++;
  }
  check(!emailConflicts(rows).length,'Unable to resolve salesman contacts safely.',409);
  return count;
}
// Only resolve legacy salesman CNIC collisions. Never rewrite linkage IDs.
function repairCnic(rows,current) {
  const live=new Set(current.map(digest)), seen=new Map(), reserved=new Set();
  const review=[];
  const key=v=>v==null?'':String(v).trim().toUpperCase();
  for (let i=0;i<rows.length;i++) {
    const d=asDoc(rows[i]);
    const value=key(d.cnic);
    reserved.add(value);
    if (!seen.has(value)) seen.set(value,[]);
    seen.get(value).push(i);
  }
  for (const group of seen.values()) {
    if (group.length<2) continue;
    for (const i of group) {
      if (live.has(digest(rows[i]))) continue;
      const doc=asDoc(rows[i]);
      // A pending label is deliberately not a national identity number.
      const base='PENDING-CNIC-'+digest(mongoose.mongo.BSON.serialize({_id:doc._id})).slice(0,16).toUpperCase();
      let label=base, n=0;
      while (reserved.has(label)) label=base+'-'+(++n);
      reserved.add(label);
      doc.cnic=label;
      rows[i]=mongoose.mongo.BSON.serialize(doc);
      review.push(String(doc.id??'row '+(i+1)));
    }
  }
  return review;
}
async function preview(id, deviceFile) {
  const { meta, fingerprint, data } = await decode(deviceFile ?? await store().read(id));
  const revision = revisionOf(await control().findOne({ _id: gateId }));
  const current = {}, conflicts = [];
  const originalContacts=emailConflicts(data.salesmen);
  const currentSales=data.salesmen ? await collection(db(),'salesmen').find({}, {raw:true}).toArray() : [];
  const autoEmails=originalContacts.length ? applyEmails(data.salesmen,[],currentSales) : 0;
  const pendingCnic=repairCnic(data.salesmen || [],currentSales);
  for (const key of names(meta.groups)) {
    const target=collection(db(), key);
    current[key] = await target.countDocuments();
    if (key !== 'users') {
      const conflict=await findConflict(target,data[key]);
      if (conflict) conflicts.push(conflict);
    }
  }
  const emailRows=originalContacts;
  const keepCompany=!!(data.company && current.company && (await collection(db(),'company')
    .find({}, {raw:true}).toArray()).some(raw=>!data.company.some(item=>item.equals(raw))));
  return { ...meta, current, fingerprint, revision, conflicts, autoEmails, pendingCnic, emailRows, keepCompany };
}
async function restore({ id, fingerprint, revision, groups, mode, confirmation, emailChanges=[] }, adminId, device) {
  check(confirmation === 'RESTORE' && ['replace', 'missing'].includes(mode), 'Confirm the restore mode and type RESTORE.');
  const storage = device ? null : store();
  const archive = await decode(device ? device.file : await storage.read(id));
  check(archive.fingerprint === fingerprint, 'The preview has changed. Preview this backup again.', 409);
  const selected = selection(groups, archive.meta.groups.filter(g => g !== 'accounts'));
  return withRestoreLock(revision, async owner => {
    const live = await snapshot(all, owner);
    if (selected.includes('stock')) {
      applyEmails(archive.data.salesmen,emailChanges,live.data.salesmen);
      repairCnic(archive.data.salesmen,live.data.salesmen);
    }
    const data = mode === 'missing' ? missingOnly(live.data, archive.data, selected) : archive.data;
    if (device) {
      check(device.safety.revision === revision && device.safety.businessHash === businessHash(live.data),
        'Business records changed. Reopen the preview and make a new safety copy.', 409);
    }
    const safety = device ? device.safety : await persist(storage, live, all, 'safety');
    const version = randomUUID();
    await transaction(async session => {
      const guard = await control().updateOne({ _id: gateId, owner, until: { $gt: new Date() } },
        { $set: { generation: version, lastRestore: { date: new Date(), adminId, id, mode,
          groups: selected, safety: safety.id } }, $unset: { owner: '', until: '' } }, { session });
      check(guard.modifiedCount === 1, 'Restore lock expired. No changes applied.', 409);
      for (const key of names(selected)) {
        const target = collection(db(), key);
        let rows=data[key];
        if (mode === 'replace') {
          // If every existing document is already in the archive, only add
          // missing rows. Otherwise use a full atomic replacement for this collection.
          const existing=new Set();
          for await (const raw of target.find({}, {session,raw:true})) existing.add(digest(raw));
          const absent=rows.filter(raw=>!existing.delete(digest(raw)));
          if (existing.size) await target.deleteMany({}, {session});
          else rows=absent;
        }
        await insertRows(db(), session, key, rows);
        const count = await target.countDocuments({}, { session });
        check(count === archive.meta.counts[key], 'Restore verification failed.', 409);
      }
    });
    return { generation: version, safety: safety.id, counts: countRows(
      Object.fromEntries(names(selected).map(key => [key, data[key]]))) };
  });
}

// All schedule times are Pakistan Standard Time, UTC+05:00 (no DST).
function nextRun({ frequency, time }, after = new Date()) {
  if (frequency === 'off') return null;
  const [h,m] = time.split(':').map(Number);
  const local = new Date(+after + 5 * 3600000);
  const month = frequency === 'monthly';
  const candidate = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(),
    month ? 1 : local.getUTCDate(), h, m));
  if (frequency === 'weekly') candidate.setUTCDate(candidate.getUTCDate() - (candidate.getUTCDay() + 6) % 7);
  const step = ({ hourly: 1, six: 6, daily: 24, weekly: 168 })[frequency];
  if (month) {
    if (candidate <= local) candidate.setUTCMonth(candidate.getUTCMonth() + 1);
  } else {
    candidate.setUTCHours(candidate.getUTCHours() +
      (Math.floor((local - candidate) / (step * 3600000)) + 1) * step);
  }
  return new Date(+candidate - 5 * 3600000);
}
async function schedule() {
  const found = await control().findOne({ _id: 'schedule' });
  return found || { ...defaults };
}
async function setSchedule({ frequency, time, days }) {
  store();
  check(['off', 'hourly', 'six', 'daily', 'weekly', 'monthly'].includes(frequency) &&
    typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) &&
    [7, 14, 30, 60, 90, 180, 365].includes(days), 'Invalid schedule or retention.');
  const cfg = { frequency, time, days };
  cfg.next = nextRun(cfg);
  try {
    await control().updateOne({ _id: 'schedule', ...available() },
      { $set: cfg, $unset: { lastError: '', claim: '', until: '' } }, { upsert: true });
  } catch (e) {
    if (e.code === 11000) throw new BackupError('A scheduled backup is running.', 409);
    throw e;
  }
  return cfg;
}
async function tick() {
  identity();
  const claim = randomUUID(), now = new Date();
  await control().updateOne({ _id: 'schedule' }, { $set: { lastCheck: now } });
  const task = await control().findOneAndUpdate({ _id: 'schedule', frequency: { $ne: 'off' },
    next: { $type: 'date', $lte: now }, ...available() },
  { $set: { claim, until: leaseEnd(), lastAttempt: now } }, { returnDocument: 'after' });
  if (!task) return { due: false };
  const done = fields => control().updateOne({ _id: 'schedule', claim },
    { $set: fields, $unset: { until: '', claim: '' } });
  try {
    const result = await create(all, 'scheduled');
    let warning = null;
    try { await store().prune(task.days); }
    catch { warning = 'Backup saved. Unable to expire older scheduled copies.'; }
    await done({ lastSuccess: new Date(), next: nextRun(task), lastError: warning });
    return { due: true, id: result.id };
  } catch (e) {
    await done({ lastError: 'Scheduled backup failed. Check storage and database access. The next scheduler run will retry.' });
    throw e;
  }
}
module.exports = { restoreBuild:'R6', deviceSnapshot, trackWrite, create, preview, restore, generation, schedule, setSchedule, tick,
  nextRun, transactionOptions, insertRows, control };
