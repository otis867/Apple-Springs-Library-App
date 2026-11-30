import { openDb, migrate, DB_PATH } from './database.js';

const db = openDb();
console.log(`Database: ${DB_PATH}`);
const applied = migrate(db, console.log);
console.log(applied.length ? `Applied ${applied.length} migration(s).` : 'Database already up to date.');
db.close();
