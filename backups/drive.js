'use strict';

// Optional single-owner Google Drive destination. Only drive.file permission
// is needed. Secrets and Google's resumable upload URL never reach the client.
const { check, MAX_FILE } = require('./archive');
const root = 'https://www.googleapis.com/drive/v3/files';
const type = 'application/octet-stream';

async function exchange(fields) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method:'POST', body:new URLSearchParams(fields), signal:AbortSignal.timeout(20000)
  });
  check(response.ok, 'Google Drive authorization failed. Reconnect the Drive account on the server.', 503);
  return response.json();
}

async function driveFetch(token, url, options = {}) {
  const target = new URL(url);
  check(target.protocol === 'https:' && target.hostname.endsWith('.googleapis.com'),
    'Invalid Drive upload destination.', 503);
  const response = await fetch(target, {
    redirect:'error', signal:AbortSignal.timeout(90000), ...options,
    headers:{ Authorization:'Bearer ' + token, ...options.headers }
  });
  check(response.ok, 'Google Drive request failed (' + response.status + '). Check the connection, folder and storage quota.', 503);
  return response;
}

function drive(site) {
  const { BACKUP_DRIVE_FOLDER: folder, BACKUP_DRIVE_CLIENT_ID: client_id,
    BACKUP_DRIVE_CLIENT_SECRET: client_secret, BACKUP_DRIVE_REFRESH_TOKEN: refresh_token } = process.env;
  check(/^[a-zA-Z0-9_-]+$/.test(folder) && client_id && client_secret && refresh_token,
    'Complete the Google Drive settings on the server.', 503);
  let token;
  const cache = new Map();
  async function request(url, options) {
    if (!token) token = (await exchange({ client_id, client_secret, refresh_token,
      grant_type:'refresh_token' })).access_token;
    return driveFetch(token, url, options);
  }
  async function lookup(name) {
    if (name && cache.has(name)) return [cache.get(name)];
    let q = "'" + folder + "' in parents and trashed = false and appProperties has { key='frostySite' and value='" + site + "' }";
    if (name) q += " and name = '" + name + "'";
    const args = new URLSearchParams({ q, spaces:'drive', pageSize:'1000', fields:'nextPageToken,files(id,name,size)' });
    const seen = new Set(), files = [];
    do {
      const page = await (await request(root + '?' + args)).json();
      for (const file of page.files || []) {
        check(!seen.has(file.name), 'Duplicate archive names in Google Drive. Resolve duplicates before continuing.', 409);
        seen.add(file.name);
        files.push(file);
        cache.set(file.name, file);
      }
      if (!page.nextPageToken) break;
      args.set('pageToken', page.nextPageToken);
    } while (true);
    return files;
  }
  async function find(name) {
    const [file] = await lookup(name);
    check(file && file.name === name, 'File missing in Google Drive. Refresh the history.', 404);
    return file;
  }
  return {
    list:async () => (await lookup()).map(item => [item.name, Number(item.size)]),
    size:async name => Number((await find(name)).size),
    async put(name, bytes) {
      const start = await request('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size', {
        method:'POST', headers:{'Content-Type':'application/json','X-Upload-Content-Type':type,
          'X-Upload-Content-Length':String(bytes.length)},
        body:JSON.stringify({ name, parents:[folder], appProperties:{ frostySite:site } })
      });
      const address = start.headers.get('location');
      check(address, 'Drive upload session unavailable.', 503);
      const saved = await (await request(address, {
        method:'PUT', headers:{'Content-Type':type}, body:bytes
      })).json();
      check(saved.id && saved.name === name && Number(saved.size) === bytes.length,
        'Google Drive did not confirm the upload.', 503);
      cache.set(name, saved);
    },
    async get(name, start, end) {
      const file = await find(name);
      const part = start != null;
      const response = await request(root + '/' + encodeURIComponent(file.id) + '?alt=media',
        part ? {headers:{Range:'bytes=' + start + '-' + end}} : {});
      check((!part || response.status === 206) && Number(response.headers.get('content-length')) <= MAX_FILE,
        'Drive returned an invalid file range.', 503);
      return Buffer.from(await response.arrayBuffer());
    },
    async remove(name) {
      // Expired scheduled copies go to Trash instead of being permanently deleted.
      const file = await find(name);
      await request(root + '/' + encodeURIComponent(file.id), { method:'PATCH',
        headers:{'Content-Type':'application/json'}, body:JSON.stringify({ trashed:true }) });
    }
  };
}
module.exports = { drive, driveFetch, exchange };
