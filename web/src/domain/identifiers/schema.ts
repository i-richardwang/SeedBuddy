import { z } from "zod";

// Unanchored and `v`-mode compatible for direct use in HTML `pattern` attributes.
export const RESOURCE_ID_PATTERN = "[A-Za-z0-9][A-Za-z0-9._\\-]{0,127}";

export const resourceIdSchema = z
  .string()
  .regex(new RegExp(`^${RESOURCE_ID_PATTERN}$`));

const SHA256 = /^[a-f0-9]{64}$/;
export const sha256Schema = z.string().regex(SHA256);

// Truncate bare SHA-256 digests and prefixed UUID/digest IDs to 8 hex chars; keep declared IDs verbatim.
const GENERATED_ID = /^[a-z]+-([0-9a-f-]{32,})$/;

export function identifierLabel(id: string): string {
  const generated = SHA256.test(id) ? id : GENERATED_ID.exec(id)?.[1];
  return generated ? generated.replaceAll("-", "").slice(0, 8) : id;
}
