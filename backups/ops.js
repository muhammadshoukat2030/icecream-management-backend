'use strict';

// Run from Backend. The recovery command never connects to DATABASE.
const fs = require('node:fs/promises');
const mongoose = require('mongoose');
const crypto = require('node:crypto');
const { store } = require('./storage');
const { decode, check, names, models, collection, MAX_FILE, BackupError } = require('./archive');
const { tick, create, transactionOptions, insertRows } = require('./service');

async function fromSource(source) {
  check(source, 'Supply an archive ID or a local file path.');
  if (source.startsWith('cloud:')) return store().read(source.slice(6));
  check((await fs.stat(source)).size <= MAX_FILE, 'Backup file is too large.');
  return fs.readFile(source);
}

async function recover(source, database, confirm) {
  const { data, meta, fingerprint } = await decode(await fromSource(source));
  console.log(JSON.stringify({ ...meta, fingerprint }, null, 2));
  if (!database) return;
  check(/^recovery_[A-Za-z0-9_-]{1,45}$/.test(database) && confirm === '--new-empty-db',
    'Choose a fresh recovery_NAME and add --new-empty-db.');
  check(process.env.RECOVERY_URI, 'Supply RECOVERY_URI for the recovery cluster.');
  const client = new mongoose.mongo.MongoClient(process.env.RECOVERY_URI);
  try {
    await client.connect();
    const target = client.db(database);
    check(!(await target.listCollections().hasNext()), 'Target database must be completely empty. Choose a new name.', 409);
    const keys = names(meta.groups);
    for (const k of keys) {
      const model = k === 'legacyPayments' ? require('../PaymentTransaction') : models[k];
      await target.createCollection(model.collection.name);
      for (const [index, options] of model.schema.indexes()) {
        await collection(target, k).createIndex(index, options);
      }
    }
    await target.createCollection('_frostyBackup');
    await client.withSession(session => session.withTransaction(async () => {
      for (const k of keys) {
        await insertRows(target, session, k, data[k]);
        check(await collection(target, k).countDocuments({}, { session }) === meta.counts[k],
          'Record count mismatch in ' + k);
      }
      await target.collection('_frostyBackup').insertOne({ _id: 'access',
        generation: crypto.randomUUID(), recoveredAt: new Date(), fingerprint }, { session });
    }, transactionOptions));
    console.log('Verified recovery in ' + database + '. Review it before connecting the app. No connection settings changed.');
    if (!meta.groups.includes('accounts')) console.log('This is a partial recovery. No accounts are present.');
  } finally { await client.close(); }
}

async function main() {
  require('dotenv').config({ quiet: true });
  const [command, source, dest, confirm] = process.argv.slice(2);
  if (command === 'key') return console.log(crypto.randomBytes(32).toString('base64'));
  if (command === 'list') {
    for (const row of await store().list()) console.log(row.id, row.size, row.groups.join(','));
    return;
  }
  if (command === 'verify') return recover(source);
  if (command === 'recover') {
    check(dest && confirm, 'Usage: node backups/ops.js recover FILE recovery_NAME --new-empty-db');
    return recover(source, dest, confirm);
  }
  if (command === 'worker') {
    store();
    const pause = require('node:timers/promises').setTimeout;
    console.log('Checking the backup schedule every minute. Stop with Ctrl+C.');
    for (;;) {
      try {
        await require('../db')();
        const result = await tick();
        if (result.due) console.log('Scheduled backup verified', result.id);
      } catch (e) {
        console.error(new Date().toISOString(), 'Scheduler failed. Retrying in one minute.', e.code || e.name);
      }
      await pause(60000);
    }
  }
  if (command === 'tick' || command === 'now') {
    try {
      await require('../db')();
      console.log(command === 'tick' ? await tick() : await create(require('./archive').all));
    } finally { await mongoose.disconnect(); }
    return;
  }
  throw new BackupError('Use key | list | now | tick | worker | verify FILE | recover FILE recovery_NAME --new-empty-db');
}
if (require.main === module) main().catch(err => {
  console.error(err instanceof BackupError ? err.message :
    'Operation failed. Check access, replica set, indexes and available space. ' + (err.code || err.name));
  process.exitCode = 1;
});
module.exports = { recover };
