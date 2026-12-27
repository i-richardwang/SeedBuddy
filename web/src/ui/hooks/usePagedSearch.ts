import { useState } from "react";

import { paginates } from "../kit/Pagination";

const PAGE_SIZE = 20;

export function usePagedSearch<T>(
  items: readonly T[],
  options: { text: (item: T) => string },
) {
  const [query, changeQuery] = useState("");
  const [page, setPage] = useState(1);
  const needle = query.trim().toLowerCase();
  const matches = items.filter((item) =>
    options.text(item).toLowerCase().includes(needle),
  );
  const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  return {
    query,
    setQuery: (next: string) => {
      changeQuery(next);
      setPage(1);
    },
    shown: matches.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE),
    pagination: paginates({ pageSize: PAGE_SIZE, total: matches.length })
      ? {
          current,
          pageSize: PAGE_SIZE,
          total: matches.length,
          onChange: setPage,
        }
      : null,
  };
}
