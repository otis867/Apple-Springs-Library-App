/**
 * Synthetic demo dataset — kept in a SEPARATE database (data/demo/) so it can never mix with real records.
 *   npm run demo:load     create/refresh the demo database
 *   npm run demo          run the server against the demo database
 *   npm run demo:remove   delete the demo database entirely
 * All names are fictional.
 */
import fs from 'fs';
import path from 'path';
const DEMO_DIR = path.join(process.cwd(), 'data', 'demo');
const cmd = process.argv[2];

if (cmd === 'remove') {
  fs.rmSync(DEMO_DIR, { recursive: true, force: true });
  console.log('Demo data removed.');
  process.exit(0);
}
if (cmd === 'serve') {
  process.env.DATA_DIR = DEMO_DIR;
  process.env.BACKUP_KEY_FILE = path.join(DEMO_DIR, 'demo-backup.key');
  await import('../server.js');
} else if (cmd === 'load') {
  fs.rmSync(DEMO_DIR, { recursive: true, force: true });
  process.env.DATA_DIR = DEMO_DIR;
  const { openDb, migrate } = await import('./database.js');
  const { hashPassword, loadPermissions } = await import('../services/auth.js');
  const catalog = await import('../services/catalog.js');
  const { createBorrower } = await import('../services/borrowers.js');
  const circ = await import('../services/circulation.js');
  const { placeHold } = await import('../services/holds.js');
  const db = openDb(path.join(DEMO_DIR, 'library.db'));
  migrate(db);
  db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id) VALUES ('demo-admin', 'Demo Administrator', ?, 1), ('demo-staff', 'Demo Staff', ?, 2)`)
    .run(hashPassword('demo-password-1'), hashPassword('demo-password-2'));
  db.prepare(`UPDATE settings SET value = 'Apple Springs ISD Library (DEMO DATA)' WHERE key = 'library_name'`).run();
  const admin: any = { ...(db.prepare('SELECT * FROM staff_accounts WHERE id = 1').get() as object), permissions: loadPermissions(db, 1) };
  const g = (n: string) => (db.prepare('SELECT id FROM genres WHERE name = ?').get(n) as any).id;
  const f = (n: string) => (db.prepare('SELECT id FROM formats WHERE name = ?').get(n) as any).id;
  const books: [string, string, string, string, number, string, string, [string, number | null][]?, number?][] = [
    ['The Lantern Keeper', 'Mira Oakes', 'Fantasy', 'Paperback', 2019, 'Elm Street Press', 'A-OAK', [['Lantern Chronicles', 1]], 3],
    ['The Lantern Thief', 'Mira Oakes', 'Fantasy', 'Paperback', 2020, 'Elm Street Press', 'A-OAK', [['Lantern Chronicles', 2]], 2],
    ['Lanterns at Dawn', 'Mira Oakes', 'Fantasy', 'Hardcover', 2022, 'Elm Street Press', 'A-OAK', [['Lantern Chronicles', null]], 1],
    ['Robots of Ridge Hollow', 'Dev Patel-Ross', 'Science fiction', 'Paperback', 2018, 'Northwind', 'B-PAT', [], 2],
    ['The Case of the Missing Mascot', 'Juno Park', 'Mystery', 'Paperback', 2021, 'Bluebird Books', 'C-PAR', [], 2],
    ['Captain Comet #1', 'Ray Alvarez', 'Science fiction', 'Comic book', 2023, 'Starlight Comics', 'COMICS', [['Captain Comet', 1]], 2],
    ['Captain Comet #2', 'Ray Alvarez', 'Science fiction', 'Comic book', 2023, 'Starlight Comics', 'COMICS', [['Captain Comet', 2]], 1],
    ['Shadow Pines', 'Hollis Grey', 'Horror', 'Graphic novel', 2020, 'Nightjar', 'GN', [], 1],
    ['Rivers of Texas', 'Ana Lucero', 'Nonfiction', 'Reference book', 2015, 'Lone Star Learning', 'REF', [], 1],
    ['Grace Under Pressure: A Life', 'T. Whitfield', 'Biography', 'Hardcover', 2017, 'Harbor House', 'BIO', [], 1],
  ];
  for (const [title, authors, genre, format, year, publisher, shelf, series, n] of books) {
    const id = catalog.createEdition(db, 1, { title, authors, primary_genre_id: g(genre), format_id: f(format), pub_year: year, publisher, series: (series ?? []).map(([name, order]) => ({ name, order })),
      tags: genre === 'Fantasy' ? ['dragons'] : [], confirm_distinct_reason: 'demo' });
    catalog.addCopies(db, 1, id, n ?? 1, { shelf_location: shelf, replacement_cost: 12 });
  }
  const names = [['Avery', 'Brooks', '5'], ['Jordan', 'Castillo', '6'], ['Riley', 'Nguyen', '7'], ['Sam', 'Okafor', '5'], ['Taylor', 'Brooks', '8'], ['Morgan', 'Ellis', '6']];
  const ids = names.map(([first_name, last_name, grade], i) => createBorrower(db, 1, { first_name, last_name, grade, school_id: `DEMO${1000 + i}`, student_email: `${first_name.toLowerCase()}.${last_name.toLowerCase()}@demo.example`, category_id: 1 }).id);
  createBorrower(db, 1, { first_name: 'Pat', last_name: 'Instructor', school_id: 'DEMOSTAFF1', category_id: 2 });
  const day = (offset: number) => new Date(Date.now() + offset * 86400000);
  circ.checkout(db, admin, ids[0], ['AS0001'], day(-20));               // overdue
  circ.checkout(db, admin, ids[1], ['AS0004', 'AS0008'], day(-5));
  circ.checkout(db, admin, ids[2], ['AS0006'], day(-30));
  circ.returnCopy(db, admin, 'AS0006', {}, day(-10));                    // returned late -> fee
  circ.checkout(db, admin, ids[3], ['AS0006'], day(-3));
  placeHold(db, 1, 3, ids[4], day(-2));
  circ.reportDamage(db, admin, 'AS0012', 'Cover torn (demo)');
  console.log(`Demo database created in ${DEMO_DIR}`);
  console.log('Sign in as demo-admin / demo-password-1  or  demo-staff / demo-password-2');
  console.log('Run "npm run demo" to start the server with demo data. "npm run demo:remove" deletes it.');
  db.close();
} else {
  console.log('Usage: tsx src/db/demo.ts load|serve|remove');
}
