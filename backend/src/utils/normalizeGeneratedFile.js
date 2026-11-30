// Some model tool calls double-encode an entire source file. Decode only
// strongly identifiable one-line source files, never individual string edits.
export function normalizeGeneratedFile(path, content) {
  if (!/\.(?:[cm]?js|jsx|ts|tsx|css|html)$/i.test(path) || typeof content !== 'string') return content;
  if (/[\r\n]/.test(content) || (content.match(/\\n/g) || []).length < 3) return content;
  if (!/\\n\s*(?:import\b|export\b|const\b|function\b|return\b|[<}@.])/i.test(content)) return content;
  let escaped = '';
  let backslashes = 0;
  for (const char of content) {
    if (char === '"' && backslashes % 2 === 0) escaped += '\\';
    escaped += char;
    backslashes = char === '\\' ? backslashes + 1 : 0;
  }
  try {
    const decoded = JSON.parse(`"${escaped}"`);
    return (decoded.match(/\n/g) || []).length >= 3 ? decoded : content;
  } catch {
    return content;
  }
}

export async function normalizeGeneratedFiles(sb) {
  const listing = await sb.commands.run("find src -type f \\( -name '*.js' -o -name '*.jsx' -o -name '*.ts' -o -name '*.tsx' -o -name '*.css' -o -name '*.html' \\) -print", { cwd: '/app', timeoutMs: 20000 });
  if (listing.exitCode !== 0) return [];
  const changed = [];
  for (const path of String(listing.stdout || '').split(/\r?\n/).filter((item) => item.startsWith('src/'))) {
    const original = await sb.files.read(`/app/${path}`);
    const normalized = normalizeGeneratedFile(path, original);
    if (normalized !== original) { await sb.files.write(`/app/${path}`, normalized); changed.push(path); }
  }
  return changed;
}
