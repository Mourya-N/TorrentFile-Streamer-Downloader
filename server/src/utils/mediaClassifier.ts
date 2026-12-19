import path from 'node:path';
import mime from 'mime-types';
import type { MediaType } from '../types/torrent.js';

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.webm', '.avi', '.mov', '.m4v', '.ts', '.m2ts', '.flv', '.wmv', '.ogv']);
const AUDIO_EXTS = new Set(['.mp3', '.flac', '.aac', '.ogg', '.opus', '.wav', '.m4a', '.wma', '.alac']);
const SUBTITLE_EXTS = new Set(['.srt', '.vtt', '.ass', '.ssa', '.sub']);
const DOC_EXTS = new Set(['.txt', '.nfo', '.md', '.pdf', '.jpg', '.jpeg', '.png']);

const DIRECT_PLAY_VIDEO_EXTS = new Set(['.mp4', '.webm', '.m4v', '.mov']);

export function classifyFile(fileName: string): { mimeType: string; mediaType: MediaType } {
  const ext = path.extname(fileName).toLowerCase();
  const detectedMime = mime.lookup(ext) || 'application/octet-stream';

  if (VIDEO_EXTS.has(ext)) {
    const fallbackMime =
      ext === '.mkv'
        ? 'video/x-matroska'
        : ext === '.ts' || ext === '.m2ts'
          ? 'video/mp2t'
          : ext === '.avi'
            ? 'video/x-msvideo'
            : detectedMime;
    return { mimeType: fallbackMime, mediaType: 'video' };
  }
  if (AUDIO_EXTS.has(ext)) {
    return { mimeType: detectedMime, mediaType: 'audio' };
  }
  if (SUBTITLE_EXTS.has(ext)) {
    const subMime = ext === '.vtt' ? 'text/vtt' : 'text/plain';
    return { mimeType: subMime, mediaType: 'subtitle' };
  }
  if (DOC_EXTS.has(ext)) {
    return { mimeType: detectedMime, mediaType: 'document' };
  }
  return { mimeType: detectedMime, mediaType: 'other' };
}

export function isDirectlyPlayableExtension(fileName: string): boolean {
  const ext = path.extname(fileName).toLowerCase();
  return DIRECT_PLAY_VIDEO_EXTS.has(ext);
}
