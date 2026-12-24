import { getLocale } from "../paraglide/runtime";
import { useClientValue } from "./kit/clientValue";

const UTC = "UTC";

function formatTimestamp(value: string, timeZone: string): string {
  return new Intl.DateTimeFormat(getLocale(), {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
    timeZoneName: timeZone === UTC ? "short" : undefined,
  }).format(new Date(value));
}

/** A timestamp for a file, which is read far from the browser that asked for it. */
export function formatUtcTimestamp(value: string): string {
  return formatTimestamp(value, UTC);
}

/** Renders in UTC for SSR and initial hydration, then switches to the browser time zone on the client. */
export function Timestamp({ value }: { value: string }) {
  const timeZone = useClientValue(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    UTC,
  );
  return <time dateTime={value}>{formatTimestamp(value, timeZone)}</time>;
}
