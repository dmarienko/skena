/**
 * The media files a file node plays: extension → MIME type, for video and audio. The extension serves the
 * file to the webview by URL (asWebviewUri), never as bytes in a message. No vscode or DOM import.
 */

export const VIDEO_TYPES: Readonly<Record<string, string>> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.ogv': 'video/ogg', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska',
};

export const AUDIO_TYPES: Readonly<Record<string, string>> = {
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg',
  '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac',
};

/** - 'video' or 'audio' for a media file's extension (any case), else null */
export function mediaKind(ext: string): 'video' | 'audio' | null {
  const e = ext.toLowerCase();
  return e in VIDEO_TYPES ? 'video' : e in AUDIO_TYPES ? 'audio' : null;
}
