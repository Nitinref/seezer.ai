// Replace only the known unsupported Bank export, preserving local names.
export function repairLucideBankImport(source) {
  return String(source).replace(/(import\s*\{)([^}]*)(\}\s*from\s*['"]lucide-react['"])/g, (match, start, names, end) => {
    const updated = names.replace(/(^|,)(\s*)Bank(\s+as\s+([\w$]+))?(?=\s*(?:,|$))/g, (_item, separator, space, alias, localName) => `${separator}${space}Landmark as ${localName || 'Bank'}`);
    return `${start}${updated}${end}`;
  });
}

export async function repairLucideBankImports(sb) {
  // Respect the installed package: do nothing if Bank exists or Landmark is absent.
  const probe = await sb.commands.run("node --input-type=module -e \"import * as icons from 'lucide-react'; process.exit(!icons.Bank && icons.Landmark ? 0 : 1)\"", { cwd: '/app', timeoutMs: 20000 });
  if (probe.exitCode !== 0) return [];
  const listing = await sb.commands.run("find src -type f \\( -name '*.jsx' -o -name '*.js' -o -name '*.tsx' -o -name '*.ts' \\) -print", { cwd: '/app', timeoutMs: 20000 });
  if (listing.exitCode !== 0) return [];
  const changed = [];
  for (const file of String(listing.stdout || '').split(/\r?\n/).filter((path) => /^src\//.test(path))) {
    const original = await sb.files.read(`/app/${file}`);
    const updated = repairLucideBankImport(original);
    if (updated !== original) { await sb.files.write(`/app/${file}`, updated); changed.push(file); }
  }
  return changed;
}
