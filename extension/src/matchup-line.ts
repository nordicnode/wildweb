// Plain-words matchup line for the den card: the shared line plus the
// also-good types as ", or X" (never a second capitalised sentence).

export function matchupLineWithAlso(line: string, alsoGood: readonly string[]): string {
  if (alsoGood.length === 0) {
    return line;
  }
  const base = line.endsWith(".") ? line.slice(0, -1) : line;
  return `${base}, or ${alsoGood.join(" or ")}.`;
}
