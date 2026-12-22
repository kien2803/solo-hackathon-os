import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * SecretStore — OS-protected local credential storage.
 *
 * Windows: DPAPI via PowerShell (ConvertTo/From-SecureString) — secrets are
 * bound to the current user+machine by the OS; no key material lives in the
 * repo. Plaintext travels to PowerShell over its stdin pipe, never argv.
 *
 * Other platforms: AES-256-GCM with a random 32-byte key kept at
 * `<dataDir>/.shos-key` (chmod 600 where supported). Honest local
 * encryption — protects against casual file copying, not an attacker who
 * already reads the user's home directory.
 *
 * Stored blobs are prefixed (`v1:dpapi:` / `v1:gcm:`) so the algorithm is
 * discoverable. A blob from another user/machine simply fails to decrypt —
 * callers treat that as "not configured", never as data to recover.
 */
export class SecretStore {
  constructor(private dataDir: string) {}

  protect(plain: string): string {
    if (process.platform === 'win32') return 'v1:dpapi:' + this.dpapi(true, plain);
    return 'v1:gcm:' + this.gcmSeal(plain);
  }

  /** Returns null when the blob can't be decrypted (other user/machine,
   *  corrupted file) — callers re-prompt rather than crash. */
  unprotect(blob: string): string | null {
    try {
      if (blob.startsWith('v1:dpapi:')) return this.dpapi(false, blob.slice(9));
      if (blob.startsWith('v1:gcm:')) return this.gcmOpen(blob.slice(7));
      return null;
    } catch {
      return null;
    }
  }

  private dpapi(encrypt: boolean, value: string): string {
    // SecureString cmdlets are OS DPAPI under the hood — entropy bound to
    // this user on this machine. stdin carries the secret, not the command
    // line (argv is world-readable via process listing).
    const ps = encrypt
      ? '$p=[Console]::In.ReadToEnd(); $s=ConvertTo-SecureString $p -AsPlainText -Force; ConvertFrom-SecureString $s'
      : '$e=[Console]::In.ReadToEnd(); $s=ConvertTo-SecureString ($e.Trim()); ' +
        '$b=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); ' +
        '[Runtime.InteropServices.Marshal]::PtrToStringBSTR($b)';
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      input: value, encoding: 'utf8', windowsHide: true,
      timeout: 15_000,
    });
    if (r.error || r.status !== 0) {
      throw new Error(`DPAPI ${r.error?.message ?? `exit ${r.status}`}`);
    }
    return r.stdout.trim();
  }

  private keyFile(): string { return path.join(this.dataDir, '.shos-key'); }

  private gcmKey(): Buffer {
    const f = this.keyFile();
    try {
      return Buffer.from(fs.readFileSync(f, 'utf8').trim(), 'hex');
    } catch { /* first run — create the key below */ }
    fs.mkdirSync(this.dataDir, { recursive: true });
    const key = crypto.randomBytes(32);
    fs.writeFileSync(f, key.toString('hex'), { mode: 0o600 });
    try { fs.chmodSync(f, 0o600); } catch { /* fs without mode bits */ }
    return key;
  }

  private gcmSeal(plain: string): string {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.gcmKey(), iv);
    const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), ct].map(b => b.toString('base64')).join('.');
  }

  private gcmOpen(blob: string): string {
    const [iv, tag, ct] = blob.split('.').map(s => Buffer.from(s, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', this.gcmKey(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
  }
}
