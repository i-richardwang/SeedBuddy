import { upgradeLegacyResults } from "./experiments/public";
import { configureDatabase } from "./infra/db/client";
import { connect } from "./infra/db/connection";
import { prepareDatabase } from "./models/public";

export function bootstrap(): void {
  configureDatabase(async () => {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is required");
    return prepareDatabase(await connect(url), [upgradeLegacyResults]);
  });
}
