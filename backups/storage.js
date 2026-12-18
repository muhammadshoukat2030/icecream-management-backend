'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { all, identity, check, MAX_FILE, digest, decode } = require('./archive');

const pattern = /^(\d{13})-(manual|scheduled|safety|import)-(\d{1,2})-([a-f0-9]{24})\.frosty$/;
function describe(id, size) {
  const match = typeof id === 'string' && pattern.exec(id);
  check(match && +match[3] > 0 && +match[3] < 16 && Number.isSafeInteger(size) &&
    size > 36 && size <= MAX_FILE, 'Invalid archive name or size.');
  return { id, size, stored: new Date(+match[1]), kind: match[2],
    groups: all.filter((_, i) => Number(match[3]) & (1 << i)) };
}
function store() {
  const { site } = identity();
  const env = process.env;
  check([env.BACKUP_BUCKET, env.BACKUP_DIR, env.BACKUP_DRIVE_FOLDER].filter(Boolean).length <= 1,
    'Select just one storage destination in backend settings.', 503);
  if (env.BACKUP_DRIVE_FOLDER) return wrap('Google Drive', require('./drive').drive(site));
  if (env.BACKUP_BUCKET) {
    const { S3Client, PutObjectCommand, GetObjectCommand, ListObjectsV2Command,
      DeleteObjectCommand, HeadObjectCommand } = require('@aws-sdk/client-s3');
    const Bucket = env.BACKUP_BUCKET, Prefix = 'frostyops/' + site + '/';
    const endpoint = env.BACKUP_ENDPOINT;
    check(!endpoint || /^https:\/\//.test(endpoint), 'Use HTTPS for the storage endpoint.', 503);
    const client = new S3Client({ region: env.BACKUP_REGION || 'us-east-1',
      ...(endpoint ? { endpoint, forcePathStyle: true } : {}), maxAttempts: 3,
      requestChecksumCalculation: 'WHEN_REQUIRED' });
    const obj = id => ({ Bucket, Key: Prefix + id });
    async function list() {
      let token, rows = [];
      do {
        const page = await client.send(new ListObjectsV2Command({ Bucket, Prefix, ContinuationToken: token }));
        for (const item of page.Contents || []) {
          rows.push([item.Key.slice(Prefix.length), item.Size]);
        }
        token = page.NextContinuationToken;
      } while (token);
      return rows;
    }
    return wrap('Private cloud storage', {
      list,
      size: async id => (await client.send(new HeadObjectCommand(obj(id)))).ContentLength,
      put: async (id, bytes) => client.send(new PutObjectCommand({ ...obj(id),
        ContentType: 'application/octet-stream', Body: bytes, IfNoneMatch: '*' })),
      async get(id, start, end) {
        const resp = await client.send(new GetObjectCommand({ ...obj(id),
          ...(start == null ? {} : { Range: 'bytes=' + start + '-' + end }) }));
        check(resp.ContentLength <= MAX_FILE, 'Backup exceeds the size limit.', 413);
        return Buffer.from(await resp.Body.transformToByteArray());
      },
      remove: id => client.send(new DeleteObjectCommand(obj(id)))
    });
  }
  check(!env.VERCEL && path.isAbsolute(env.BACKUP_DIR || ''),
    'Set up Google Drive or a private BACKUP_BUCKET. A persistent server can also use BACKUP_DIR.', 503);
  const dir = path.join(env.BACKUP_DIR, site);
  const file = id => path.join(dir, id);
  const init = () => fs.mkdir(dir, { recursive: true, mode: 0o700 });
  return wrap('Private server storage', {
    async list() {
      await init();
      const rows = [];
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        if (entry.isFile() && pattern.test(entry.name)) rows.push([entry.name, (await fs.stat(file(entry.name))).size]);
      }
      return rows;
    },
    size: async id => (await fs.stat(file(id))).size,
    async put(id, bytes) {
      await init();
      const temp = file(id) + '.part';
      await fs.writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
      await fs.rename(temp, file(id));
    },
    async get(id, start, end) {
      if (start == null) return fs.readFile(file(id));
      const handle = await fs.open(file(id), 'r');
      try {
        const buffer = Buffer.alloc(end - start + 1);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
        return buffer.subarray(0, bytesRead);
      } finally { await handle.close(); }
    },
    remove: id => fs.unlink(file(id))
  });
}
function wrap(label, driver) {
  async function list() {
    return (await driver.list()).filter(([id, n]) => pattern.test(id) && n > 36 && n <= MAX_FILE)
      .map(([id, n]) => describe(id, n)).sort((a,b) => b.stored - a.stored);
  }
  async function info(id) {
    describe(id, 37); // Validate before touching any filesystem path or key.
    return describe(id, await driver.size(id));
  }
  async function read(id, start, end) {
    const { size } = await info(id);
    check(start == null || (start >= 0 && start <= end && end < size), 'Invalid file range.');
    const bytes = await driver.get(id, start, end);
    check(bytes.length === (start == null ? size : end - start + 1), 'Incomplete backup read.', 503);
    return bytes;
  }
  async function save(bytes, kind, selected) {
    const mask = all.reduce((m, g, i) => selected.includes(g) ? m | (1 << i) : m, 0);
    const id = [Date.now(), kind, mask, randomBytes(12).toString('hex')].join('-') + '.frosty';
    const row = describe(id, bytes.length);
    await driver.put(id, bytes);
    const downloaded = await read(id);
    check(digest(downloaded) === digest(bytes), 'Backup verification failed.', 503);
    await decode(downloaded);
    return row;
  }
  async function prune(days) {
    // Never remove manual, imported, or safety copies. Only run after a verified
    // scheduled full backup. Preserve at least the latest two scheduled copies.
    const rows = (await list()).filter(r => r.kind === 'scheduled');
    for (const row of rows.slice(2)) {
      if (+row.stored < Date.now() - days * 86400000) await driver.remove(row.id);
    }
  }
  return { label, list, read, save, prune, info };
}
module.exports = { store };
