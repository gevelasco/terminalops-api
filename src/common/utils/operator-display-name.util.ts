/** Etiqueta corta para tablas: alias o primer nombre + primer apellido. */
export function formatOperatorFirstGivenNameAndPaternalSurname(
  fullName: string,
): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return '';
  }
  if (parts.length === 1) {
    return parts[0]!;
  }
  if (parts.length === 2) {
    return `${parts[0]} ${parts[1]}`;
  }
  if (parts.length === 3) {
    return `${parts[0]} ${parts[1]}`;
  }
  return `${parts[0]} ${parts[2]}`;
}

export function resolveOperatorTableLabel(input: {
  name?: string | null;
  alias?: string | null;
}): string | undefined {
  const alias = input.alias?.trim();
  if (alias) {
    return alias;
  }
  const name = input.name?.trim();
  if (!name) {
    return undefined;
  }
  return formatOperatorFirstGivenNameAndPaternalSurname(name);
}