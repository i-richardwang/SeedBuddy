import { createServerFn } from "@tanstack/react-start";

import {
  userPasswordUpdateSchema,
  userRefSchema,
  userRequestSchema,
  userRoleUpdateSchema,
  userStatusUpdateSchema,
} from "../domain/auth/schema";
import {
  createUser as createUserService,
  deleteUser,
  listUsers,
  revokeUserSessions,
  setUserPassword,
  setUserRole,
  setUserStatus,
} from "../server/auth/public";
import { administrator } from "./access";

export const getUsers = createServerFn({ method: "GET" })
  .middleware([administrator])
  .handler(() => listUsers());

export const createUser = createServerFn({ method: "POST" })
  .middleware([administrator])
  .validator(userRequestSchema)
  .handler(({ data }) => createUserService(data));

export const updateUserRole = createServerFn({ method: "POST" })
  .middleware([administrator])
  .validator(userRoleUpdateSchema)
  .handler(({ data, context }) => setUserRole(context.user, data));

export const updateUserPassword = createServerFn({ method: "POST" })
  .middleware([administrator])
  .validator(userPasswordUpdateSchema)
  .handler(({ data, context }) => setUserPassword(context.user, data));

export const updateUserStatus = createServerFn({ method: "POST" })
  .middleware([administrator])
  .validator(userStatusUpdateSchema)
  .handler(({ data, context }) => setUserStatus(context.user, data));

export const removeUserSessions = createServerFn({ method: "POST" })
  .middleware([administrator])
  .validator(userRefSchema)
  .handler(({ data }) => revokeUserSessions(data));

export const removeUser = createServerFn({ method: "POST" })
  .middleware([administrator])
  .validator(userRefSchema)
  .handler(({ data, context }) => deleteUser(context.user, data));
