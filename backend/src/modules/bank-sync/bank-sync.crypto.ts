import { createHash, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import type { ProviderCredentialsBundle } from './bank-sync.provider.js';

export function computePkceS256Challenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

export function generatePkceVerifier(): string {
  return randomBytes(48).toString('base64url');
}

export function generateOAuthState(): string {
  return randomBytes(24).toString('base64url');
}

function deriveKey(rawMasterKey: string): Buffer {
  return createHash('sha256').update(`spendsense-banksync-creds-v1:${rawMasterKey}`, 'utf8').digest();
}

export function encryptCredentialsBundle(
  bundle: ProviderCredentialsBundle,
  masterSecret: string,
): string {
  const key = deriveKey(masterSecret);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = JSON.stringify(bundle);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${ciphertext.toString('hex')}`;
}

export function decryptCredentialsBundle(
  encrypted: string,
  masterSecret: string,
): ProviderCredentialsBundle {
  const parts = encrypted.split(':');
  if (parts.length !== 5 || parts[0] !== 'enc' || parts[1] !== 'v1') {
    throw new Error('Malformed encrypted BankSync credentials bundle.');
  }
  const [, , ivHex, tagHex, ctHex] = parts;
  const key = deriveKey(masterSecret);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const json = Buffer.concat([
    decipher.update(Buffer.from(ctHex, 'hex')),
    decipher.final(),
  ]).toString('utf8');
  return JSON.parse(json) as ProviderCredentialsBundle;
}

export function encryptSecretText(plaintext: string, masterSecret: string): string {
  const key = deriveKey(masterSecret);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${ciphertext.toString('hex')}`;
}

export function decryptSecretText(encrypted: string, masterSecret: string): string {
  const parts = encrypted.split(':');
  if (parts.length !== 5 || parts[0] !== 'enc' || parts[1] !== 'v1') {
    throw new Error('Malformed encrypted BankSync secret value.');
  }
  const [, , ivHex, tagHex, ctHex] = parts;
  const key = deriveKey(masterSecret);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([
    decipher.update(Buffer.from(ctHex, 'hex')),
    decipher.final(),
  ]).toString('utf8');
}
