import { createServerFn } from "@tanstack/react-start";

import { signedIn } from "./access";

export const getSession = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(async ({ context }) => {
    return { user: context.user };
  });
