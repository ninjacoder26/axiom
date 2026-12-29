#!/usr/bin/env node
/**
 * AXIOM admin credential generator.
 *
 * - Creates a cryptographically random 256-bit admin password (64 hex chars).
 * - Prints the password ONCE (secure setup output) and never stores it in the app.
 * - Produces an Argon2id verifier for ADMIN_PASSWORD_HASH and a random
 *   ADMIN_SESSION_SECRET.
 *
 * Optional: set AXIOM_CREDENTIAL_FILE=/path/to/file to also write the password
 * to an owner-only file (mode 600). The path is git-ignored when it is
 * `.axiom-admin-credential` in the project root.
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import { Algorithm, hash } from '@node-rs/argon2';

const password = randomBytes(32).toString('hex'); // 256 bits → 64 hex characters
const sessionSecret = randomBytes(32).toString('hex');

const verifier = await hash(password, {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19456, // 19 MiB (OWASP minimum)
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
});

console.log('AXIOM admin credential — shown once, store it safely');
console.log('======================================================');
console.log(`Admin URL path: /admin`);
console.log(`Password (64 hex chars): ${password}`);
console.log('');
console.log('Add these to your protected environment (never commit them):');
console.log(`ADMIN_PASSWORD_HASH=${verifier}`);
console.log(`ADMIN_SESSION_SECRET=${sessionSecret}`);
console.log('');

const file = process.env.AXIOM_CREDENTIAL_FILE;
if (file) {
  writeFileSync(
    file,
    [
      'AXIOM admin credential (owner only — delete after storing it safely)',
      'URL path: /admin',
      `Password: ${password}`,
      `Generated: ${new Date().toISOString()}`,
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  chmodSync(file, 0o600);
  console.log(`The password was also written to ${file} (mode 600, git-ignored).`);
}
