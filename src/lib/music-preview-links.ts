// The CLI's temporary WAV lives outside the web root and is deleted after the turn.
// Keep external references and the app's own playback controls intact.
const temporaryWav = /\[[^[\]\r\n]*\]\(\s*(?:(?:https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?)?\/|(?:\.\.?\/)*)audio-[\w-]+\/[^)\r\n]*?\.wav(?:[?#][^)\s]*)?\s*\)/gi;

export function withoutMusicPreviewLinks(text: string): string {
  if (!text.includes('audio-')) return text;
  const clean = text.replace(temporaryWav, '');
  return clean === text ? text : clean.replace(/\n{3,}/g, '\n\n').trim();
}
