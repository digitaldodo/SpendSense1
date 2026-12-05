import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ValidationError } from '../../shared/errors.js';

export interface WebhookUrlSecurityOptions {
  readonly env: 'development' | 'production' | 'test';
  readonly allowlist: readonly string[];
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

function inCidr4(ip: string, network: string, maskBits: number): boolean {
  const ipNum = ipv4ToInt(ip);
  const netNum = ipv4ToInt(network);
  const mask = maskBits === 0 ? 0 : (~0 << (32 - maskBits)) >>> 0;
  return (ipNum & mask) === (netNum & mask);
}

/**
 * Checks whether a literal IPv4 or IPv6 address points to private, link-local,
 * cloud metadata, unspecified, or reserved ranges (SSRF protection).
 */
export function isRestrictedIpAddress(rawIp: string, allowLocalLoopback: boolean): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = isIP(ip);
  if (version === 0) {
    return true;
  }

  if (version === 4) {
    if (allowLocalLoopback && ip === '127.0.0.1') {
      return false;
    }
    if (
      inCidr4(ip, '0.0.0.0', 8) ||
      inCidr4(ip, '10.0.0.0', 8) ||
      inCidr4(ip, '100.64.0.0', 10) ||
      inCidr4(ip, '127.0.0.0', 8) ||
      inCidr4(ip, '169.254.0.0', 16) || // Cloud metadata + link-local
      inCidr4(ip, '172.16.0.0', 12) ||
      inCidr4(ip, '192.0.0.0', 24) ||
      inCidr4(ip, '192.0.2.0', 24) ||
      inCidr4(ip, '192.168.0.0', 16) ||
      inCidr4(ip, '198.18.0.0', 15) ||
      inCidr4(ip, '198.51.100.0', 24) ||
      inCidr4(ip, '203.0.113.0', 24) ||
      inCidr4(ip, '224.0.0.0', 4) ||
      inCidr4(ip, '240.0.0.0', 4)
    ) {
      return true;
    }
    return false;
  }

  // IPv6 mapped IPv4 (e.g. ::ffff:169.254.169.254 or ::ffff:127.0.0.1)
  if (ip.startsWith('::ffff:')) {
    const embedded = ip.slice('::ffff:'.length);
    if (isIP(embedded) === 4) {
      return isRestrictedIpAddress(embedded, false);
    }
  }

  if (ip === '::' || ip === '::1') {
    return !(allowLocalLoopback && ip === '::1');
  }
  if (ip.startsWith('fc') || ip.startsWith('fd')) {
    return true; // ULA fc00::/7
  }
  if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) {
    return true; // Link-local fe80::/10
  }
  if (ip.startsWith('ff')) {
    return true; // Multicast
  }

  return false;
}

function isLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]';
}

function matchesAllowlist(parsed: URL, allowlist: readonly string[], isDevOrTest: boolean): boolean {
  if (allowlist.length === 0) {
    return false;
  }

  for (const rawEntry of allowlist) {
    let allowedUrl: URL;
    try {
      allowedUrl = new URL(rawEntry);
    } catch {
      continue;
    }

    if (allowedUrl.protocol !== parsed.protocol) {
      continue;
    }
    if (allowedUrl.hostname.toLowerCase() !== parsed.hostname.toLowerCase()) {
      continue;
    }

    if (allowedUrl.port) {
      if (parsed.port === allowedUrl.port) {
        return true;
      }
      continue;
    }

    // If allowlist entry omits port for local test loopback in dev/test, allow any port on that loopback host.
    if (isDevOrTest && isLocalHostname(parsed.hostname)) {
      return true;
    }

    // Otherwise require standard port (empty parsed.port) or exact default port.
    const defaultPort = parsed.protocol === 'https:' ? '443' : '80';
    if (parsed.port === '' || parsed.port === defaultPort) {
      return true;
    }
  }

  return false;
}

/**
 * Validates callback URL syntax, HTTPS requirements, allowlist membership, and static IP restrictions.
 */
export function validateWebhookCallbackUrl(
  rawUrl: unknown,
  options: WebhookUrlSecurityOptions,
): string {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new ValidationError('callback_url is required.');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new ValidationError('callback_url must be a valid HTTP(S) URL.');
  }

  if (parsed.username || parsed.password) {
    throw new ValidationError('callback_url must not contain embedded URL credentials.');
  }
  if (parsed.hash) {
    throw new ValidationError('callback_url must not contain a URL fragment.');
  }

  const isDevOrTest = options.env !== 'production';
  const localLoopback = isLocalHostname(parsed.hostname);

  if (parsed.protocol !== 'https:') {
    if (!(isDevOrTest && parsed.protocol === 'http:' && localLoopback)) {
      throw new ValidationError(
        'callback_url must use https:// (http:// is restricted to localhost/127.0.0.1 in development or test).',
      );
    }
  }

  const bareHost = parsed.hostname.replace(/^\[|\]$/g, '');
  if (isIP(bareHost) !== 0 && isRestrictedIpAddress(bareHost, isDevOrTest && localLoopback)) {
    throw new ValidationError(
      'callback_url targets a blocked or private IP address.',
      'WEBHOOK_SSRF_BLOCKED',
    );
  }

  if (!matchesAllowlist(parsed, options.allowlist, isDevOrTest)) {
    throw new ValidationError(
      'callback_url is not permitted by configured BANKSIM_WEBHOOK_ALLOWLIST.',
      'WEBHOOK_URL_NOT_ALLOWLISTED',
    );
  }

  return parsed.toString();
}

/**
 * Performs runtime dispatch SSRF checks including DNS resolution against DNS rebinding.
 */
export async function assertWebhookDispatchSafe(
  callbackUrl: string,
  options: WebhookUrlSecurityOptions,
): Promise<void> {
  const normalized = validateWebhookCallbackUrl(callbackUrl, options);
  const parsed = new URL(normalized);
  const bareHost = parsed.hostname.replace(/^\[|\]$/g, '');
  const allowLoopback = options.env !== 'production' && isLocalHostname(parsed.hostname);

  if (isIP(bareHost) === 0) {
    const resolved = await lookup(bareHost, { all: true });
    if (resolved.length === 0) {
      throw new ValidationError(`Could not resolve webhook host "${bareHost}".`, 'WEBHOOK_DNS_FAILED');
    }
    for (const record of resolved) {
      if (isRestrictedIpAddress(record.address, allowLoopback)) {
        throw new ValidationError(
          `Webhook host "${bareHost}" resolved to restricted address ${record.address}.`,
          'WEBHOOK_SSRF_BLOCKED',
        );
      }
    }
  }
}
