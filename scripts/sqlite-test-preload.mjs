// Preload for `npm run test:sqlite`: runs the test suite with every local store in SQLite (the desktop layout)
// instead of JSON files. Windows cannot delete an open SQLite file, so the test process closes its SQLite
// files before a test removes its temporary folder.
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { closeSqlite } from '../src/sqlite-storage.mjs';

process.env.SYLON_STORAGE = 'sqlite';
const require = createRequire(import.meta.url);
const promises = require('node:fs/promises');
const remove = promises.rm;
promises.rm = async (...args) => { closeSqlite(); return remove(...args); };
syncBuiltinESMExports();
