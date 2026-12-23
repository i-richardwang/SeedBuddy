import type { ArchiveGaps } from "../../domain/experiments/read-model";
import { m } from "../../paraglide/messages";

export function hasGaps({ waiting, failed, unread }: ArchiveGaps): boolean {
  return waiting + failed + unread > 0;
}

/** Which photographs would be kept without a finished reading, and what that means. */
export function ArchiveGapsNote({
  gaps,
  description,
}: {
  gaps: ArchiveGaps;
  description: string;
}) {
  const lines = [
    gaps.waiting > 0 && m.exp_archive_gaps_waiting({ count: gaps.waiting }),
    gaps.failed > 0 && m.exp_archive_gaps_failed({ count: gaps.failed }),
    gaps.unread > 0 && m.exp_archive_gaps_unread({ count: gaps.unread }),
  ].filter((line) => line !== false);
  return (
    <div className="flex flex-col gap-2">
      <ul className="list-disc ps-5">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p>{description}</p>
    </div>
  );
}
