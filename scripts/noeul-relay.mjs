// One private SQLite file only stores random, short-lived replay identifiers.
// No customer, order, payment, or credential data goes into this database.
import { DatabaseSync } from 'node:sqlite';
import { createNoeulRelay } from '../server/payments/noeul-relay.js';
const db = new DatabaseSync(process.env.NONCE_DB || './relay-nonces.sqlite');
db.exec('CREATE TABLE IF NOT EXISTS replay (nonce TEXT PRIMARY KEY, expires INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS expiry ON replay(expires)');
const clean = db.prepare('DELETE FROM replay WHERE expires < ?');
const insert = db.prepare('INSERT OR IGNORE INTO replay(nonce,expires) VALUES (?,?)');
function claim(nonce, expires, now) {
  clean.run(now);
  return insert.run(nonce, expires).changes === 1;
}
setInterval(() => clean.run(Date.now()), 60000).unref();
createNoeulRelay(process.env, undefined, claim).listen(Number(process.env.PORT || 4082), '127.0.0.1');
