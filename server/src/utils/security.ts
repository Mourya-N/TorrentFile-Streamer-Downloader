import path from 'node:path';
import fs from 'node:fs/promises';

const MAGNET_REGEX = /^magnet:\?xt=urn:btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})(&.*)?$/;
const INFOHASH_HEX_REGEX = /^[a-fA-F0-9]{40}$/;
const INFOHASH_BASE32_REGEX = /^[a-zA-Z2-7]{32}$/;

export function validateMagnetOrHash(input: string): { valid: boolean; normalizedMagnet?: string; infoHash?: string; error?: string } {
  const trimmed = input.trim();
  if (!trimmed) {
    return { valid: false, error: 'Input is empty.' };
  }
  if (trimmed.length > 4096) {
    return { valid: false, error: 'Magnet URI exceeds maximum allowed length (4096 chars).' };
  }

  if (INFOHASH_HEX_REGEX.test(trimmed)) {
    const hash = trimmed.toLowerCase();
    return {
      valid: true,
      infoHash: hash,
      normalizedMagnet: `magnet:?xt=urn:btih:${hash}`,
    };
  }

  if (INFOHASH_BASE32_REGEX.test(trimmed)) {
    return {
      valid: true,
      infoHash: trimmed.toUpperCase(),
      normalizedMagnet: `magnet:?xt=urn:btih:${trimmed.toUpperCase()}`,
    };
  }

  const match = MAGNET_REGEX.exec(trimmed);
  if (!match) {
    return {
      valid: false,
      error: 'Invalid magnet URI or infohash. Expected magnet:?xt=urn:btih:<40-char hex or 32-char base32>.',
    };
  }

  return {
    valid: true,
    infoHash: match[1].toLowerCase(),
    normalizedMagnet: trimmed,
  };
}

export function safeResolveWithin(baseDir: string, targetPath: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, targetPath);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error(`Path traversal detected: ${targetPath}`);
  }
  return resolvedTarget;
}

export function sanitizeFilename(name: string): string {
  return path.basename(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
}

export async function getAvailableDiskBytes(targetDir: string): Promise<number> {
  try {
    await fs.mkdir(targetDir, { recursive: true });
    const stats = await fs.statfs(targetDir);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return 0;
  }
}
