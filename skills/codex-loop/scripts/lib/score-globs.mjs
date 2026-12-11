export function validScoreGlob(glob) {
  if (typeof glob !== 'string' || /[\s\0\\]|^[A-Za-z]:/.test(glob)) return false;
  const parts = glob.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) return false;
  const file = parts.pop();
  const dot = file.lastIndexOf('.');
  const stem = dot > 0 ? file.slice(0, dot) : file;
  // A wildcard basename plus just an extension would exclude a whole language.
  return parts.some(dir => /[^*?.]/.test(dir)) || !/[*?]/.test(file) || /[^*?.]/.test(stem);
}

export function compileScoreGlob(glob) {
  const wildcards = { '**/': '(?:[^/]+/)*', '**': '.*', '*': '[^/]*', '?': '[^/]' };
  const pattern = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/(?<![^/])\*\*\/|\*\*|\*|\?/g, token => wildcards[token]);
  return new RegExp('^' + pattern + '(?!.)', 'su');
}
