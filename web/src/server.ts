import handler from "@tanstack/react-start/server-entry";

import { bootstrap } from "./server/bootstrap";
import { enableBackgroundImageAnalysis } from "./server/images/public";

if (import.meta.env.DEV) {
  process.env.SEEDBUDDY_IMAGE_ANALYSIS_URL ??= new URL(
    "./server/images/dish-thread.ts",
    import.meta.url,
  ).href;
}

bootstrap();
enableBackgroundImageAnalysis();

export default handler;
