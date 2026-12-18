'use strict';

// All collection names come from the application's own Mongoose models.
// No archive can choose a collection name, query, index or update operator.
const mongoose = require('mongoose');
const { BSON } = mongoose.mongo;
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const gzip = promisify(require('node:zlib').gzip);
const gunzip = promisify(require('node:zlib').gunzip);
const bcrypt = require('bcrypt');

const groups = {
  stock: {
    categories: require('../categoriesSchema'), products: require('../productsSchema'),
    suppliers: require('../suppliersSchema'), salesmen: require('../salesmanSchema'),
    invoices: require('../invoiceSchema')
  },
  expenses: {
    profiles: require('../ExpenseProfile'), expenses: require('../expenseModel'),
    // Current payments are embedded. Preserve any legacy standalone payments too.
    // Avoid registering the retired model in the web server, which would
    // automatically create old collections and indexes on startup.
    legacyPayments: { collection: { name: 'expensePayments' } }
  },
  settings: { company: require('../companySettingsSchema') },
  accounts: { users: require('../adminSchema') }
};
const all = Object.keys(groups);
const models = Object.assign({}, ...Object.values(groups));
const LIMIT = 48 * 1024 * 1024;
const MAX_FILE = LIMIT + 1024 * 1024;
const CHUNK = 2 * 1024 * 1024;
const MAGIC = Buffer.from('FROSTY01');
const hashPattern = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

class BackupError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
function check(ok, message, status) { if (!ok) throw new BackupError(message, status); }
function identity() {
  const key = Buffer.from(process.env.BACKUP_KEY || '', 'base64');
  const site = process.env.BACKUP_SITE || '';
  check(key.length === 32 && key.toString('base64') === process.env.BACKUP_KEY &&
    /^[a-zA-Z0-9_-]{3,60}$/.test(site),
    'Set BACKUP_SITE and a 32-byte base64 BACKUP_KEY on the backend.', 503);
  return { key, site };
}
function selection(values, allowed = all) {
  check(Array.isArray(values) && values.length > 0 && values.length <= all.length &&
    values.every(g => allowed.includes(g)) && new Set(values).size === values.length,
    'Select at least one available data group.');
  return all.filter(g => values.includes(g));
}
const names = selected => selected.flatMap(g => Object.keys(groups[g]));
const collection = (db, name) => db.collection(models[name].collection.name);
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const asDoc = raw => BSON.deserialize(raw, { promoteValues: false });
const countRows = data => Object.fromEntries(Object.entries(data).map(([k,v]) => [k, v.length]));

async function readData(db, session, selected) {
  const data = {};
  let length = 0;
  for (const name of names(selected)) {
    const rows = data[name] = [];
    const cursor = collection(db, name).find({}, { session, raw: true, batchSize: 250 });
    for await (let raw of cursor) {
      if (name === 'users') {
        const user = BSON.deserialize(raw);
        check(typeof user.password === 'string' && user.password, 'An account needs a password reset before backup.', 409);
        if (!hashPattern.test(user.password)) {
          // The legacy login path supports plaintext. Never write plaintext to the archive.
          user.password = await bcrypt.hash(user.password, 12);
          raw = BSON.serialize(user);
        }
      }
      length += raw.length;
      check(length <= LIMIT, 'This database exceeds the 48 MiB backup limit. Use Atlas recovery.', 413);
      rows.push(raw);
    }
  }
  return data;
}

// Frame each raw BSON document separately to preserve Date, ObjectId, binary,
// integer widths, exact field names (including qunatity), and nested payments.
async function encode(data, selected, created) {
  const { key, site } = identity();
  const header = BSON.serialize({ version: 1, site, created, groups: selected, counts: countRows(data) });
  const raw = Buffer.concat([header, ...names(selected).flatMap(k => data[k])]);
  check(raw.length <= LIMIT, 'This backup exceeds the 48 MiB limit.', 413);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(MAGIC);
  const encrypted = cipher.update(await gzip(raw));
  return Buffer.concat([MAGIC, iv, encrypted, cipher.final(), cipher.getAuthTag()]);
}

async function decode(file) {
  const { key, site } = identity();
  const invalid = 'Invalid backup, wrong site or encryption key, or damaged file.';
  check(Buffer.isBuffer(file) && file.length > 36 && file.length <= MAX_FILE &&
    file.subarray(0, 8).equals(MAGIC), invalid);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, file.subarray(8, 20));
    decipher.setAAD(MAGIC);
    decipher.setAuthTag(file.subarray(-16));
    const raw = await gunzip(Buffer.concat([decipher.update(file.subarray(20, -16)), decipher.final()]),
      { maxOutputLength: LIMIT });
    let pos = 0;
    function next() {
      const size = raw.readInt32LE(pos);
      check(size >= 5 && pos + size <= raw.length, invalid);
      pos += size;
      return raw.subarray(pos - size, pos);
    }
    const meta = BSON.deserialize(next());
    const selected = selection(meta.groups);
    check(meta.site === site && meta.version === 1 && meta.created instanceof Date &&
      Number.isFinite(+meta.created) && selected.join() === meta.groups.join() &&
      Object.keys(meta.counts).join() === names(selected).join(), invalid);
    const data = {};
    for (const name of names(selected)) {
      const n = meta.counts[name];
      check(Number.isSafeInteger(n) && n >= 0 && n <= raw.length / 5, invalid);
      const rows = data[name] = [];
      for (let i = 0; i < n; i++) {
        const bytes = next();
        const row = BSON.deserialize(bytes);
        check(row._id != null && (name !== 'users' || hashPattern.test(row.password)), invalid);
        rows.push(bytes);
      }
    }
    check(pos === raw.length, invalid);
    return { meta, data, fingerprint: digest(file) };
  } catch { throw new BackupError(invalid); }
}

module.exports = { all, groups, models, names, selection, collection, countRows, identity,
  readData, encode, decode, digest, asDoc, check, BackupError, CHUNK, MAX_FILE };
