import { createMiddleware, getGlobalStartContext } from "@tanstack/react-start";

import { isAdmin } from "../domain/auth/schema";

function sessionUser() {
  const user = getGlobalStartContext()?.user;
  if (!user) throw new Response("Unauthorized", { status: 401 });
  return user;
}

/** Every Server Function declares one of these, so who may call it is read off its definition. */
export const signedIn = createMiddleware({ type: "function" }).server(
  ({ next }) => next({ context: { user: sessionUser() } }),
);

export const administrator = createMiddleware({ type: "function" }).server(
  ({ next }) => {
    const user = sessionUser();
    if (!isAdmin(user)) throw new Response("Forbidden", { status: 403 });
    return next({ context: { user } });
  },
);
