'use strict';
/* Manual backup: node scripts/backup.js */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const db = process.env.DB_PATH || path.join(root, 'data', 'db.json');
const dir = process.env.BACKUP_DIR || path.join(root, 'data', 'backups');
if (!fs.existsSync(db)) { console.error('No database found at', db); process.exit(1); }
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, 'db-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json');
fs.copyFileSync(db, file);
console.log('Backup created:', file);
