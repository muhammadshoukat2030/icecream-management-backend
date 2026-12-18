'use strict';

// Run this ONCE on the owner's computer, never in a public server route.
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { homedir } = require('node:os');
const { driveFetch, exchange } = require('./drive');
const { BackupError, check } = require('./archive');

async function connect() {
  const [source, site] = process.argv.slice(2);
  check(source && /^[a-zA-Z0-9_-]{3,60}$/.test(site || ''),
    'Usage: node backups/drive-connect.js PATH_TO_DESKTOP_CLIENT_JSON BACKUP_SITE');
  const config = JSON.parse(await fs.readFile(source, 'utf8')).installed;
  check(config?.client_id && config.client_secret, 'Use a Google Desktop app OAuth client JSON.');
  const { client_id, client_secret } = config;
  const state = crypto.randomBytes(32).toString('hex');
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const server = http.createServer();
  await new Promise((resolve,reject) => server.once('error',reject).listen(0, '127.0.0.1', resolve));
  const redirect_uri = 'http://127.0.0.1:' + server.address().port + '/';
  let timer;
  try {
    const code = await new Promise((resolve,reject) => {
      timer = setTimeout(() => reject(new BackupError('Sign-in timed out. Run the command again.')), 300000);
      server.on('request', (req,res) => {
        const params = new URL(req.url, redirect_uri).searchParams;
        res.setHeader('Content-Type','text/plain');
        res.setHeader('Cache-Control','no-store');
        if (params.get('state') !== state) { res.writeHead(400).end('Invalid request.'); return; }
        if (!params.get('code')) {
          res.end('Access was not granted. Close this tab.');
          reject(new BackupError('Google Drive access was not granted.'));
          return;
        }
        res.end('Return to your terminal to finish setup. You can close this tab.');
        resolve(params.get('code'));
      });
      const params = new URLSearchParams({ client_id, redirect_uri, state, response_type:'code',
        scope:'https://www.googleapis.com/auth/drive.file', prompt:'consent', access_type:'offline',
        code_challenge_method:'S256', code_challenge:challenge });
      console.log('Open this address in a browser on this computer within 5 minutes.\nhttps://accounts.google.com/o/oauth2/v2/auth?' + params);
    });
    const { access_token, refresh_token } = await exchange({ client_id, client_secret, code,
      code_verifier:verifier, redirect_uri, grant_type:'authorization_code' });
    check(refresh_token, 'No refresh token received. Run setup and grant offline access.');
    const files = 'https://www.googleapis.com/drive/v3/files';
    const mimeType = 'application/vnd.google-apps.folder';
    const args = new URLSearchParams({
      q:"trashed = false and mimeType = '" + mimeType + "' and appProperties has { key='frostyRoot' and value='" + site + "' }",
      fields:'files(id)'
    });
    const found = (await (await driveFetch(access_token, files+'?'+args)).json()).files || [];
    check(found.length < 2, 'Multiple backup folders found. Verify the correct folder in Drive.');
    const folder = found[0] || await (await driveFetch(access_token, files, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ name:'FrostyOps - ' + site, mimeType, appProperties:{ frostyRoot:site } })
    })).json();
    check(folder.id, 'Backup folder unavailable.');
    const output = path.join(homedir(), 'frosty-drive-' + site + '-' + Date.now() + '.env');
    const settings = { BACKUP_DRIVE_CLIENT_ID:client_id, BACKUP_DRIVE_CLIENT_SECRET:client_secret,
      BACKUP_DRIVE_FOLDER:folder.id, BACKUP_DRIVE_REFRESH_TOKEN:refresh_token };
    await fs.writeFile(output, Object.entries(settings).map(([k,v]) => k+'='+v).join('\n')+'\n',
      {flag:'wx', mode:0o600});
    console.log('Private Drive settings saved to ' + output + '. Add them to backend secrets only. Never upload this file to the website.');
  } finally { clearTimeout(timer); server.close(); }
}
connect().catch(error => {
  console.error(error instanceof BackupError ? error.message : 'Setup failed. Check your Desktop OAuth JSON, Drive API access and internet connection.');
  process.exitCode = 1;
});
