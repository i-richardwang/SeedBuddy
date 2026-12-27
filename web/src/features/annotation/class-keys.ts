export function classShortcut(
  classes: readonly string[],
  name: string,
): string | null {
  const index = classes.indexOf(name);
  return classes.length > 1 && index >= 0 && index < 9
    ? String(index + 1)
    : null;
}

export function classForShortcut(
  classes: readonly string[],
  key: string,
): string | null {
  return classes.find((name) => classShortcut(classes, name) === key) ?? null;
}

export function nextClass(classes: readonly string[], name: string): string {
  return classes[(classes.indexOf(name) + 1) % classes.length]!;
}
