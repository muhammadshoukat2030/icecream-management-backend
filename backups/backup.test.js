'use strict';

// No access to application credentials. Only a disposable local replica set.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const mongoose = require('mongoose');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { nextRun } = require('./service');

test('PKT schedule boundaries and upcoming run', () => {
  const when = (frequency, at) => nextRun({ frequency, time: '02:15' }, new Date(at)).toISOString();
  assert.equal(when('six', '2026-12-14T21:15:00Z'), '2026-12-15T03:15:00.000Z');
  assert.equal(when('hourly', '2026-12-14T20:20:00Z'), '2026-12-14T21:15:00.000Z');
  assert.equal(when('weekly', '2026-12-14T21:15:00Z'), '2026-12-20T21:15:00.000Z');
  assert.equal(when('monthly', '2026-12-14T21:15:00Z'), '2026-12-31T21:15:00.000Z');
  assert.equal(when('daily', '2026-12-14T21:15:00Z'), '2026-12-15T21:15:00.000Z');
  assert.equal(nextRun({ frequency: 'off' }), null);
});

test('backup and restore API on a disposable replica set', { skip: !process.env.FROSTY_TEST_URI }, async t => {
  const uri = process.env.FROSTY_TEST_URI;
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\/\?replicaSet=[\w-]+(?:&serverSelectionTimeoutMS=\d+)?$/);
  const name = 'backup_test_' + crypto.randomBytes(8).toString('hex');
  const target = 'recovery_' + name;
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'frosty-test-'));
  const password = crypto.randomBytes(12).toString('hex');
  const secret = () => crypto.randomBytes(32).toString('base64');
  Object.assign(process.env, { DATABASE: uri.replace('/?', '/' + name + '?'), BACKUP_KEY: secret(),
    JWT_SECRET: secret(), BACKUP_DIR: base, BACKUP_BUCKET: '', BACKUP_DRIVE_FOLDER: '', BACKUP_SITE: name,
    VERCEL: '', CRON_SECRET: secret(), RECOVERY_URI: uri });
  const app = require('../server');
  const svc = require('./service');
  const { all, models, collection, decode, CHUNK, asDoc } = require('./archive');
  const { recover } = require('./ops');
  const { store } = require('./storage');
  await require('../db')();
  const server = app.listen(0, '127.0.0.1');
  const db = mongoose.connection.db;
  const dest = mongoose.connection.getClient().db(target);
  t.after(async () => {
    server.close();
    await db.dropDatabase();
    await dest.dropDatabase();
    await mongoose.disconnect();
    await fs.rm(base, { recursive: true, force: true });
  });
  await Promise.all(Object.values(models).map(model => model.init?.()));
  const raw = n => collection(db, n);
  const hash = await bcrypt.hash(password, 4);
  const admin = (await raw('users').insertOne({ name:'Test Owner', role:'admin', email:'a@example.test',password:hash })).insertedId;
  const employee = (await raw('users').insertOne({ name:'Test Staff', role:'employee', email:'b@example.test',password:hash })).insertedId;
  const auth = id => 'token=' + jwt.sign({ id }, process.env.JWT_SECRET);
  const url = 'http://127.0.0.1:' + server.address().port;
  async function request(route, method='GET', body, id=admin, custom={}) {
    const binary = Buffer.isBuffer(body);
    const r = await fetch(url + route, { method, headers: {
      'X-Frosty-Backup': '1', Cookie: auth(id), ...custom,
      ...(body ? { 'content-type': binary ? 'application/octet-stream' : 'application/json' } : {}) },
      body: binary ? body : JSON.stringify(body) });
    const data = r.headers.get('content-type')?.includes('application/octet-stream') ?
      Buffer.from(await r.arrayBuffer()) : await r.json();
    return { status: r.status, data };
  }
  await t.test('ordinary account and category routes, missing configuration and access control', async () => {
    const key = process.env.BACKUP_KEY;
    delete process.env.BACKUP_KEY;
    assert.equal((await request('/backups')).status,503);
    assert.equal((await request('/getMe')).data.role,'admin');
    assert.equal((await request('/categories')).status,200);
    process.env.BACKUP_KEY = key;
    assert.equal((await request('/backups','GET',undefined,employee)).status,403);
    assert.equal((await request('/backups','POST',{groups:all},employee)).status,403);
    assert.equal((await request('/backups','POST',{groups:['users']})).status,400);
    assert.equal((await request('/backups','POST',{groups:all},admin,{'X-Frosty-Backup':''})).status,403);
    assert.equal((await request('/backups/cron')).status,401);
    assert.equal((await request('/backups')).status,200);
    assert.equal((await request('/backups/health')).data.schedule.frequency,'off');
    assert.equal((await request('/backups/health','GET',undefined,employee)).status,403);
    const post = await request('/categories','POST',{id:1,name:'Cones'});
    assert.ok(post.status < 300, JSON.stringify(post));
    assert.equal((await request('/categories')).data.data.length,1);
  });
  const created = new Date('2026-12-10T12:00Z');
  const p = (await raw('products').insertOne({ id:9, category:'Cones', qunatity:72, price:new mongoose.mongo.Double(2) })).insertedId;
  await raw('suppliers').insertOne({ id:50, email:'test', products:[p], outstandingBalance:100 });
  await raw('salesmen').insertOne({ id:22, name:'T', cnic:'0000', email:'test', outstandingBalance:30 });
  await raw('invoices').insertOne({ id:12, date:created, type:'supplier', invoiceNo:1, partyId:50, items:[{productId:9}] });
  await raw('expenses').insertOne({ id:'E1', invoiceNo:'EXP1', paymentHistory:[{id:'p',amount:201,date:created}] });
  await raw('company').insertOne({key:'default',company:{companyName:'Sample'},billTemplates:{ header:'Original' },
    testAttachment:crypto.randomBytes(CHUNK+4096) });
  let row, preview, bytes;
  await t.test('full archive, authenticated preview, multi-part download, tampering and upload', async () => {
    const result = await request('/backups','POST',{groups:all});
    assert.equal(result.status,200,JSON.stringify(result));
    row = result.data;
    const path = '/backups/' + row.id;
    preview = (await request(path+'/preview')).data;
    assert.equal(preview.counts.invoices,1);
    assert.equal((await request(path+'/preview','GET',undefined,employee)).status,403);
    const a = (await request(path+'/part/0')).data, b = (await request(path+'/part/1')).data;
    assert.equal(a.length, CHUNK);
    bytes = Buffer.concat([a,b]);
    assert.equal(bytes.length,row.size);
    assert.ok(!bytes.includes(Buffer.from('Sample')));
    const altered = Buffer.from(bytes);
    altered[35] ^= 1;
    await assert.rejects(decode(altered),/Invalid backup/);
    const site = process.env.BACKUP_SITE;
    process.env.BACKUP_SITE = 'different';
    await assert.rejects(decode(bytes),/Invalid backup/);
    process.env.BACKUP_SITE = site;
    const file = await decode(bytes);
    assert.equal(+asDoc(file.data.invoices[0]).date,+created);
    assert.ok(asDoc(file.data.suppliers[0]).products[0].equals(p));
    const upload = '/backups/import/' + crypto.randomBytes(16).toString('hex');
    assert.equal((await request(upload+'/0/2','POST',a)).status,200);
    const imported = await request(upload+'/1/2','POST',b);
    assert.equal(imported.data.kind,'import', JSON.stringify(imported));
    assert.equal((await request(upload+'/0/1','POST',b)).status,400);
    await assert.rejects(store().read('../outside'),/Invalid archive/);
  });
  const action = async button => request('/backups/'+row.id+'/restore','POST',
    { groups:['stock'], password, confirmation:'RESTORE', mode:'replace', fingerprint:preview.fingerprint,
      revision:(await svc.preview(row.id)).revision,...button });
  await t.test('password, scope, stale preview and incompatible merges rejected', async () => {
    assert.equal((await action({password:'incorrect'})).status,403);
    assert.equal((await action({groups:['accounts']})).status,400);
    assert.equal((await action({fingerprint:'changed'})).status,409);
    await raw('products').updateOne({id:9},{$set:{qunatity:1}});
    assert.equal((await action({mode:'missing'})).status,409);
    assert.equal((await raw('products').findOne({id:9})).qunatity,1);
  });
  await t.test('atomic rollback on insert failure, and no changes on safety write failure', async () => {
    const target = models.products.collection.name;
    await db.command({collMod:target,validator:{qunatity:{$lt:10}}, validationLevel:'strict'});
    assert.equal((await action({})).status,503);
    assert.equal((await raw('products').findOne({id:9})).qunatity,1);
    assert.equal((await raw('categories').countDocuments()),1);
    await db.command({collMod:target,validator:{}});
    const rename = fs.rename;
    try {
      fs.rename = async () => { throw new Error('disk full'); };
      assert.equal((await action({})).status,503);
      assert.equal((await raw('products').findOne({id:9})).qunatity,1);
    } finally { fs.rename = rename; }
  });
  await t.test('restore selected groups, retain accounts and newer expenses, fence old offline writes', async () => {
    await raw('expenses').updateOne({},{$set:{notes:'newer'}});
    const r = await action({});
    assert.equal(r.status,200,JSON.stringify(r));
    assert.ok(r.data.safety);
    assert.equal((await raw('products').findOne({id:9})).qunatity,72);
    assert.equal((await raw('expenses').findOne()).notes,'newer');
    assert.equal((await raw('users').countDocuments()),2);
    const post = {'X-Frosty-Generation':'initial'};
    assert.equal((await request('/categories','POST',{id:2,name:'Late'},admin,post)).status,412);
    await raw('products').deleteOne({id:9});
    const fill = await action({mode:'missing'});
    assert.equal(fill.status,200,JSON.stringify(fill));
    assert.equal((await raw('products').countDocuments()),1);
    assert.equal((await raw('products').findOne()).price,2);
  });
  await t.test('normal purchase, stock issue, balances, duplicate guard and partial backup', async () => {
    const post = async (id, type, partyId, partyName, qty) => request('/invoices','POST',{
      id, type, partyId, partyName, date:created, invoiceNo:2, netTotal:qty*10, subtotal:qty*10,
      cash:0, balance:qty*10, items:[{productId:9,productName:'Cone',price:10,quantity:qty,amount:qty*10}]
    });
    await raw('suppliers').updateOne({id:50},{$set:{companyName:'Sample supplier'}});
    const purchase = await post(21,'supplier',50,'Sample supplier',5);
    assert.equal(purchase.status,201,JSON.stringify(purchase));
    assert.equal((await raw('products').findOne({id:9})).qunatity,77);
    assert.equal((await raw('suppliers').findOne({id:50})).outstandingBalance,50);
    const issue = await post(22,'salesman',22,'T',2);
    assert.equal(issue.status,201,JSON.stringify(issue));
    assert.equal((await post(22,'salesman',22,'T',2)).data.alreadyExists,true);
    assert.equal((await raw('products').findOne({id:9})).qunatity,75);
    assert.equal((await raw('salesmen').findOne({id:22})).outstandingBalance,20);
    const stale = await action({revision:preview.revision});
    assert.equal(stale.status,409);
    assert.match(stale.data.message,/live data/);
    const partial = await svc.create(['expenses']);
    const decoded = await decode(await store().read(partial.id));
    assert.deepEqual(Object.keys(decoded.data),['profiles','expenses','legacyPayments']);
    assert.ok(!decoded.data.users);
    assert.equal((await action({id:partial.id,fingerprint:decoded.fingerprint})).status,409);
    const invalid = await request('/backups/'+partial.id+'/restore','POST',
      {groups:['stock'], mode:'replace', fingerprint:decoded.fingerprint, confirmation:'RESTORE',password});
    assert.equal(invalid.status,400);
  });
  await t.test('active changes and concurrent restores block replacement', async () => {
    const gate = svc.control();
    const until = new Date(Date.now()+60000);
    await gate.updateOne({_id:'access'},{$set:{writers:[{id:'writer',until}]}});
    assert.equal((await action({})).status,409);
    await gate.updateOne({_id:'access'},{$set:{writers:[],owner:'someone',until}});
    assert.equal((await request('/categories','POST',{id:9,name:'Other'})).status,503);
    assert.equal((await action({})).status,409);
    await gate.updateOne({_id:'access'},{$unset:{owner:'',until:''}});
    assert.equal((await raw('categories').countDocuments()),1);
  });
  await t.test('schedule claims only once, status and storage listing', async () => {
    assert.equal((await request('/backups/schedule','PUT',{frequency:'six',time:'02:00',days:30})).status,200);
    await svc.control().updateOne({_id:'schedule'},{$set:{next:new Date(0)}});
    const cron = () => request('/backups/cron','GET',undefined,admin,{Authorization:'Bearer '+process.env.CRON_SECRET});
    const run = await Promise.all([cron(),cron()]);
    assert.equal(run.filter(r=>r.data.due).length,1);
    assert.equal((await store().list()).filter(f=>f.kind==='scheduled').length,1);
    assert.ok((await request('/backups')).data.schedule.lastSuccess);
  });
  await t.test('retention keeps latest two scheduled backups and all manual copies', async () => {
    const root = path.join(base,name);
    for (let i=0;i<3;i++) {
      const id = (Date.now()-(40+i)*86400000) + '-scheduled-15-' + crypto.randomBytes(12).toString('hex') + '.frosty';
      await fs.writeFile(path.join(root,id),bytes);
    }
    await store().prune(30);
    const items = await store().list();
    assert.equal(items.filter(r=>r.kind==='scheduled').length,2);
    assert.ok(items.some(r=>r.id===row.id));
  });
  await t.test('disaster recovery restores accounts and indexes into a separate empty database only', async () => {
    const source = 'cloud:'+row.id;
    await recover(source,target,'--new-empty-db');
    assert.equal((await collection(dest,'users').findOne({_id:admin})).password,hash);
    assert.equal(+(await collection(dest,'expenses').findOne()).paymentHistory[0].date,+created);
    assert.ok((await collection(dest,'invoices').indexes()).some(x=>x.key.invoiceNo && x.unique));
    await assert.rejects(recover(source,target,'--new-empty-db'), /completely empty/);
  });
  await t.test('device backups work with only a site and key, without permanent server storage', async () => {
    const directory = process.env.BACKUP_DIR;
    delete process.env.BACKUP_DIR;
    process.env.VERCEL = '1';
    try {
      const health = await request('/backups/health');
      assert.equal(health.data.serverStorage,false);
      const config = health.data.device;
      const device = args => request('/backups/device','POST',
        { owner:config.owner, site:config.site, ...args });
      const transfer = async entry => {
        const parts = [];
        for(let i=0;i<Math.ceil(entry.size/entry.chunk);i++) {
          const result = await request('/backups/'+entry.id+'/part/'+i);
          assert.equal(result.status,200);
          parts.push(result.data);
        }
        return Buffer.concat(parts);
      };
      assert.equal((await request('/backups/device','POST',{},employee)).status,403);
      assert.equal((await device({owner:'different',kind:'scheduled'})).status,409);
      assert.equal((await device({kind:'manual',groups:['database']})).status,400);
      const local = await device({kind:'scheduled'});
      assert.equal(local.status,200,JSON.stringify(local));
      const out = local.data;
      assert.deepEqual(out.groups, all);
      assert.ok(out.size > CHUNK);
      const content = await transfer(out);
      const decoded = await decode(content);
      assert.equal(decoded.fingerprint,out.hash);
      assert.ok(!content.includes(Buffer.from('Sample')));
      const other = (await raw('users').insertOne({name:'Admin 2',email:'admin2@example.test',role:'admin',password:hash})).insertedId;
      assert.equal((await request('/backups/'+out.id+'/part/0','GET',undefined,other)).status,410);
      await raw('users').deleteOne({_id:other});
      assert.equal((await request('/backups/device/'+out.id,'DELETE')).status,200);
      assert.equal((await request('/backups/'+out.id+'/part/0')).status,410);
      const upload = async bytes => {
        const token = crypto.randomBytes(16).toString('hex');
        const total = Math.ceil(bytes.length/CHUNK);
        let r;
        for(let i=0;i<total;i++) r = await request('/backups/import/'+token+'/'+i+'/'+total+'?device=1',
          'POST',bytes.subarray(i*CHUNK,(i+1)*CHUNK));
        return r;
      };
      const bad = Buffer.from(content);
      bad[40] ^= 1;
      assert.equal((await upload(bad)).status,400);
      const input = await upload(content);
      assert.equal(input.status,200,JSON.stringify(input));
      const id = input.data.id;
      const current = (await raw('products').findOne({id:9})).qunatity;
      await raw('products').updateOne({id:9},{$set:{qunatity:current+10}});
      const meta = (await request('/backups/'+id+'/preview')).data;
      const action = safety => request('/backups/'+id+'/restore','POST',{
        revision:meta.revision, fingerprint:meta.fingerprint, mode:'replace',
        confirmation:'RESTORE', groups:['stock'],password,safety
      });
      assert.equal((await action()).status,400);
      assert.equal((await device({kind:'safety',source:id,revision:'outdated'})).status,409);
      const safety = (await device({kind:'safety',source:id,revision:meta.revision})).data;
      assert.ok(safety.id && !safety.hash);
      assert.equal((await action({id:safety.id,hash:'bad'})).status,409);
      assert.equal((await raw('products').findOne({id:9})).qunatity,current+10);
      const recovered = await decode(await transfer(safety));
      assert.equal(+asDoc(recovered.data.products[0]).qunatity,current+10);
      const proof = {id:safety.id,hash:recovered.fingerprint};
      await raw('products').updateOne({id:9},{$set:{qunatity:current+12}});
      assert.equal((await action(proof)).status,409);
      await raw('products').updateOne({id:9},{$set:{qunatity:current+10}});
      const ok = await action(proof);
      assert.equal(ok.status,200,JSON.stringify(ok));
      assert.equal((await raw('products').findOne({id:9})).qunatity,current);
      assert.equal((await request('/backups/'+id+'/preview')).status,410);
      assert.equal(await db.collection('_frostyUpload').countDocuments({batch:{$exists:true}}),0);
    } finally { process.env.BACKUP_DIR=directory;process.env.VERCEL=''; }
  });

  await t.test('legacy duplicated salesman emails, separate company protection and both restore modes', async ()=>{
    const sales=raw('salesmen');
    await sales.dropIndex('email_1');
    await sales.dropIndex('cnic_1');
    await sales.insertMany([{id:34,name:'A',cnic:'34',email:'same@example.test'},
      {id:35,name:'B',cnic:'34',email:'same@example.test',outstandingBalance:200},
      {id:36,name:'C',cnic:null},{id:37,name:'D',email:null}]);
    const copy=await svc.create(['stock','settings']);
    await sales.deleteMany({id:{$gte:34}});
    await sales.createIndex({email:1},{unique:true});
    await sales.createIndex({cnic:1},{unique:true});
    await raw('company').updateOne({},{$set:{'company.companyName':'Keep'}});
    const meta=await svc.preview(copy.id);
    assert.ok(meta.keepCompany);
    assert.equal(meta.emailRows.length,4);
    const corrections=meta.emailRows.filter(x=>x.name!=='A').map(x=>({row:x.row,email:x.name+'@example.test'}));
    const run=(emailChanges,mode='missing',groups=['stock'])=>request('/backups/'+copy.id+'/restore','POST',{
      groups,password,confirmation:'RESTORE',mode,emailChanges,fingerprint:meta.fingerprint,revision:meta.revision});
    assert.equal(meta.autoEmails,3);
    assert.equal(meta.pendingCnic.length,4);
    assert.equal((await run([{row:99,email:'a@example.test'}])).status,409);
    assert.equal((await run(corrections,'missing',['stock','settings'])).status,409);
    assert.equal(await sales.countDocuments({id:35}),0);
    const result=await run(undefined);
    assert.equal(result.status,200,JSON.stringify(result.data));
    assert.equal((await sales.findOne({id:35})).outstandingBalance,200);
    assert.equal((await raw('company').findOne()).company.companyName,'Keep');
    const again=await svc.preview(copy.id);
    assert.equal(again.fingerprint,meta.fingerprint);
    meta.revision=again.revision;
    await sales.updateOne({id:35},{$set:{outstandingBalance:1}});
    const repaired=await sales.find({email:/@restore[.]invalid$/}).toArray();
    assert.equal(repaired.length,3);
    const pending=await sales.find({cnic:/^PENDING-CNIC-/}).toArray();
    assert.equal(pending.length,4);
    assert.equal(new Set(pending.map(d=>d.cnic)).size,4);
    assert.equal((await sales.findOne({id:22})).cnic,'0000');
    assert.equal((await run(undefined,'replace')).status,200);
    for(const item of pending) assert.equal((await sales.findOne({_id:item._id})).cnic,item.cnic);
    for(const item of repaired) assert.equal((await sales.findOne({_id:item._id})).email,item.email);
    assert.equal((await sales.findOne({id:35})).outstandingBalance,200);
    assert.equal(await sales.countDocuments({id:{$gte:34}}),4);
  });
  await t.test('fresh default company and real unique conflicts', async () => {
    const company=raw('company');
    await company.deleteMany({});
    await company.insertOne({key:'default',company:{companyName:'New'}});
    const restored=await action({groups:['settings']});
    assert.equal(restored.status,200,JSON.stringify(restored.data));
    assert.equal((await company.findOne()).company.companyName,'Sample');
    assert.equal(await company.countDocuments(),1);
    const categories=raw('categories');
    await categories.insertOne({id:808,name:'Extra'});
    const copy=await svc.create(['stock']);
    await categories.deleteOne({id:808});
    await categories.createIndex({legacyNumber:1},{unique:true});
    const meta=await svc.preview(copy.id);
    assert.match(meta.conflicts[0],/categories.*legacyNumber/);
    assert.equal((await request('/backups/health')).data.restoreBuild,'R6');
    const conflict=await request('/backups/'+copy.id+'/restore','POST',{
      groups:['stock'],password,confirmation:'RESTORE',mode:'replace',
      fingerprint:meta.fingerprint,revision:meta.revision});
    assert.equal(conflict.status,409,JSON.stringify(conflict.data));
    assert.match(conflict.data.message,/categories.*legacyNumber/);
    assert.equal(await categories.countDocuments(),1);
    assert.ok(await categories.findOne({id:1}));
  });

});
