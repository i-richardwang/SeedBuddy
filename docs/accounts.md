# Accounts

Authentication uses [Better Auth](https://better-auth.com) backed by PostgreSQL at `/api/auth/*`. There is no self-service sign-up; accounts sign in with email and password.

- **Roles**: `admin` manages accounts under **Users** and shared Workers; `member` uses the workbench, manages personal Workers, and changes their own password.
- **Lifecycle**:
  - **Suspend**: Immediately ends browser sessions, blocks sign-in, and rejects programmatic credentials until reinstated: `401` for API keys (suspended or insufficient scope) and suspended OAuth tokens; `403` for insufficient-scope OAuth tokens and suspended personal Worker tokens.
  - **Delete**: Removes the account, sessions, personal photo inbox entries, and personal Workers while preserving experiment records.
- **Bootstrap**: Initial admin credentials and public origin (`BETTER_AUTH_URL`) are configured via [`.env.example`](../.env.example).
- **Programmatic access**: Under **Integrations**, each account can issue scoped personal API keys (`Experiment records`, `Image annotation`, `Models & training`) and revoke authorized MCP OAuth clients.

The MCP audience is `/api/mcp`. The `experiments` scope covers experiment records, observations, readings and culture events. The `models` scope covers corpus transfer, model versions, weights, training and inference retries. The `annotation` scope opens the visual review tools. Direct HTTP access to `/api/auth/admin/*` and `/api/auth/api-key/*` is disabled (`404`).
