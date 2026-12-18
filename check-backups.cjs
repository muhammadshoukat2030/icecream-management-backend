'use strict';

// Local check only. No credentials, database connection or HTTP requests needed.
const fs = require('node:fs');
const path = require('node:path');
function verify() {
  const root = fs.readdirSync(__dirname);
  if (!root.includes('backups')) {
    throw new Error('Create the lowercase backups folder next to server.js and copy all backup files into it.');
  }
  const files = fs.readdirSync(path.join(__dirname, 'backups'));
  const needed = ['routes.js','archive.js','storage.js','drive.js','service.js','ops.js','drive-connect.js'];
  const missing = needed.filter(name => !files.includes(name));
  if (missing.length) throw new Error('Missing or incorrectly capitalized backup files: ' + missing.join(', '));
  const auth = fs.readFileSync(path.join(__dirname, 'authController.js'), 'utf8');
  if (!auth.includes('POST /backups/device') || !auth.includes('GET /backups/health') || !auth.includes('POST /backups/:id/restore')) {
    throw new Error('Include the matching authController.js with backup permissions.');
  }
  require.resolve('@aws-sdk/client-s3');
  require('./backups/drive.js');
  const register = require('./backups/routes.js');
  const app = require('./server.js');
  if (typeof register !== 'function' || !app.router?.stack?.some(layer => layer.route?.path === '/backups/device')) {
    throw new Error('The backup routes did not load. Include the matching server.js.');
  }
  console.log('OK - server.js loaded and registered the backup routes.');
}
try { verify(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
