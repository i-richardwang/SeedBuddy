import { eq } from "drizzle-orm";

import { isAdmin, workbenchUserSchema } from "../../domain/auth/schema";
import type { Executor } from "../infra/db/client";
import { users } from "../infra/db/schema";

/** For callers that know only an account ID, such as an API key's owner. */
export async function isAdministrator(
  user: string,
  db: Executor,
): Promise<boolean> {
  const [account] = await db
    .select({ role: users.role })
    .from(users)
    .where(eq(users.id, user));
  const role = workbenchUserSchema.shape.role.safeParse(account?.role);
  return role.success && isAdmin({ role: role.data });
}
