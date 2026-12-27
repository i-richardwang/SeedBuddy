import { redirect as routerRedirect } from "@tanstack/react-router";

import {
  type WorkbenchUser,
  workbenchUserSchema,
} from "../../../domain/auth/schema";
import { auth } from "../../auth/public";

export async function readSession(
  headers: Headers,
): Promise<WorkbenchUser | null> {
  const session = await (await auth()).api.getSession({ headers });
  if (!session || session.user.banned) return null;
  return workbenchUserSchema.parse(session.user);
}

export function redirect(to: string): Response {
  return routerRedirect({ href: to, statusCode: 303 });
}
