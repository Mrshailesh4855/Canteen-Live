'use strict';
/* Restore: stop the server first, then: node scripts/restore-backup.js data/backups/<file>.json */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const src = process.argv[2];
if (!src || !fs.existsSync(src)) {
  console.error('Usage: node scripts/restore-backup.js <backup-file.json>');
  process.exit(1);
}
const data = JSON.parse(fs.readFileSync(src, 'utf8'));
if (!Array.isArray(data.menu) || !Array.isArray(data.orders)) {
  console.error('Invalid backup file.');
  process.exit(1);
}
const db = process.env.DB_PATH || path.join(root, 'data', 'db.json');
fs.mkdirSync(path.dirname(db), { recursive: true });
if (fs.existsSync(db)) fs.copyFileSync(db, db + '.before-restore');
fs.copyFileSync(src, db);
console.log('Restored', src, '->', db);
console.log('Start the server again to use the restored data.');
