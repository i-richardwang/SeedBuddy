import { Link } from "@tanstack/react-router";
import { Search, SearchX } from "lucide-react";
import { type ReactNode, useState } from "react";

import { matchesSample, type SampleFilters } from "../../domain/corpus/filters";
import type { SampleOverview } from "../../domain/corpus/read-model";
import type { ModelTag } from "../../domain/corpus/schema";
import type { Model } from "../../domain/models/schema";
import { m } from "../../paraglide/messages";
import { useRouteRefresh } from "../../ui/hooks/useRouteRefresh";
import { Empty } from "../../ui/kit/Empty";
import { Flexbox } from "../../ui/kit/Flex";
import { Icon } from "../../ui/kit/Icon";
import { Input } from "../../ui/kit/Input";
import { Pagination } from "../../ui/kit/Pagination";
import { PreviewThumb } from "../../ui/kit/PreviewLayout";
import { Select } from "../../ui/kit/Select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableSelectionCell,
  TableSelectionHead,
} from "../../ui/kit/Table";
import { Tag } from "../../ui/kit/Tag";
import { TextLink } from "../../ui/kit/TextLink";
import { ToggleGroup } from "../../ui/kit/ToggleGroup";
import { modelName } from "../../ui/model-names";
import { previewSrc } from "../../ui/viewport/picture";
import {
  BoxCount,
  hasQualityNotes,
  ImageQuality,
  ImageStatus,
} from "./image-facts";
import { RemoveImageButton } from "./RemoveImageButton";
import { SampleTags, SplitControl } from "./SampleControls";
import { SampleSelectionBar } from "./SampleSelectionBar";

const PAGE_SIZE = 20;

export function CorpusTable({
  model,
  tags,
  filters,
  hasCurrentVersion,
  setFilters,
  empty,
  images,
}: {
  model: Model;
  tags: ModelTag[];
  filters: SampleFilters;
  hasCurrentVersion: boolean;
  setFilters: (filters: SampleFilters) => void;
  empty: ReactNode;
  images: SampleOverview[];
}) {
  useRouteRefresh(
    10_000,
    hasCurrentVersion &&
      images.some(
        (image) =>
          image.inferenceStatus === "queued" ||
          image.inferenceStatus === "running" ||
          (image.inferenceStatus === null &&
            image.state !== "reviewed" &&
            image.detectionCount === null),
      ),
  );
  const { split, filter, tag, q } = filters;
  const [page, setPage] = useState(1);
  const [acrossPages, setAcrossPages] = useState(false);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const matches = images.filter((image) => matchesSample(image, filters));
  const current = Math.min(
    page,
    Math.max(1, Math.ceil(matches.length / PAGE_SIZE)),
  );
  const shown = matches.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const selectedRows = (acrossPages ? matches : shown).filter((image) =>
    checked.has(image.digest),
  );
  const selected = selectedRows.map((image) => image.digest);
  const allShown =
    shown.length > 0 && shown.every((image) => checked.has(image.digest));
  const change = (update: SampleFilters) => {
    setPage(1);
    setAcrossPages(false);
    setChecked(new Set());
    setFilters(update);
  };
  const tick = (digests: string[], on: boolean) => {
    if (acrossPages) setAcrossPages(false);
    setChecked((previous) => {
      const next = new Set(
        acrossPages
          ? shown
              .filter((image) => previous.has(image.digest))
              .map((image) => image.digest)
          : previous,
      );
      for (const digest of digests) {
        if (on) next.add(digest);
        else next.delete(digest);
      }
      return next;
    });
  };
  return (
    <>
      <Table
        aria-label={m.corpus_images_table({ model: modelName(model) })}
        size="small"
        narrow="cards"
        toolbar={
          images.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <Input
                aria-label={m.corpus_search()}
                className="w-48"
                placeholder={m.corpus_search()}
                prefix={<Icon icon={Search} size={14} />}
                size="small"
                type="search"
                value={q ?? ""}
                onChange={(event) => {
                  change({ q: event.target.value || undefined });
                }}
              />
              <ToggleGroup
                aria-label={m.corpus_state_filter()}
                variant="outlined"
                value={filter ?? "all"}
                options={[
                  { value: "all", label: m.corpus_state_all() },
                  { value: "pendingAi", label: m.ai_pending_images_tab() },
                  { value: "reviewed", label: m.reviewed_label() },
                  { value: "unreviewed", label: m.to_review_label() },
                ]}
                onChange={(filter) =>
                  change({ filter: filter === "all" ? undefined : filter })
                }
              />
              <Select
                aria-label={m.image_split()}
                value={split ?? "all"}
                onChange={(split) =>
                  change({
                    split:
                      split === "val" || split === "train" ? split : undefined,
                  })
                }
                options={[
                  { value: "all", label: m.corpus_all_splits() },
                  { value: "train", label: m.image_split_train() },
                  { value: "val", label: m.image_split_val() },
                ]}
              />
              <Select
                aria-label={m.corpus_tags()}
                value={tag ?? ""}
                onChange={(id) => change({ tag: id || undefined })}
                options={[
                  { value: "", label: m.corpus_all_tags() },
                  ...tags.map((t) => ({ value: t.id, label: t.name })),
                ]}
              />
            </div>
          ) : undefined
        }
        footer={
          matches.length > PAGE_SIZE ? (
            <Pagination
              current={current}
              total={matches.length}
              pageSize={PAGE_SIZE}
              onChange={(next) => {
                if (!acrossPages) setChecked(new Set());
                setPage(next);
              }}
            />
          ) : undefined
        }
        empty={
          images.length === 0 ? (
            empty
          ) : matches.length === 0 ? (
            <Empty
              icon={SearchX}
              title={m.corpus_no_matches()}
              description={m.corpus_no_matches_description()}
            />
          ) : undefined
        }
      >
        <TableHeader>
          <tr>
            <TableSelectionHead
              checked={allShown}
              indeterminate={
                !allShown && shown.some((image) => checked.has(image.digest))
              }
              disabled={!shown.length}
              onChange={(on) =>
                tick(
                  shown.map((image) => image.digest),
                  on,
                )
              }
            />
            <TableHead>{m.image_label()}</TableHead>
            <TableHead className="w-44">{m.status_label()}</TableHead>
            <TableHead>{m.image_split()}</TableHead>
            <TableHead>{m.corpus_tags()}</TableHead>
            <TableHead className="w-1/4">{m.corpus_column_quality()}</TableHead>
            <TableHead className="w-20" numeric>
              {m.boxes_label()}
            </TableHead>
            <TableHead className="w-12">
              <span className="sr-only">{m.column_actions()}</span>
            </TableHead>
          </tr>
        </TableHeader>
        <TableBody>
          {shown.map((image) => {
            return (
              <TableRow
                key={image.digest}
                data-state={checked.has(image.digest) ? "selected" : undefined}
                clickable
              >
                <TableSelectionCell
                  aria-label={image.filename}
                  checked={checked.has(image.digest)}
                  onChange={(on) => tick([image.digest], on)}
                />
                <TableCell cellSlot="title">
                  <Flexbox horizontal align="center" gap={10}>
                    <PreviewThumb src={previewSrc(image.digest)} alt="" />
                    <TextLink
                      className="block max-w-80 truncate"
                      render={
                        <Link
                          to="/models/$model/images/$digest"
                          params={{ model: model.id, digest: image.digest }}
                          search={filters}
                        />
                      }
                    >
                      {image.filename}
                    </TextLink>
                  </Flexbox>
                </TableCell>
                <TableCell cellLabel={m.status_label()}>
                  <ImageStatus image={image} />
                </TableCell>
                <TableCell cellLabel={m.image_split()}>
                  <SplitControl model={model.id} sample={image} />
                </TableCell>
                <TableCell cellLabel={m.corpus_tags()}>
                  <SampleTags model={model.id} sample={image} tags={tags} />
                </TableCell>
                <TableCell cellLabel={m.corpus_column_quality()}>
                  <Flexbox horizontal align="center" gap={6} wrap="wrap">
                    {model.area === "dish" && image.dish ? (
                      <Tag size="small">{m.corpus_dish()}</Tag>
                    ) : null}
                    {(model.area !== "dish" ||
                      !image.dish ||
                      hasQualityNotes(image)) && <ImageQuality image={image} />}
                  </Flexbox>
                </TableCell>
                <TableCell cellLabel={m.boxes_label()} numeric>
                  <BoxCount image={image} />
                </TableCell>
                <TableCell cellSlot="actions" className="text-end">
                  <RemoveImageButton model={model} image={image} />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {selected.length > 0 && (
        <div className="pointer-events-none sticky bottom-0 flex shrink-0 justify-center *:pointer-events-auto">
          <SampleSelectionBar
            model={model.id}
            tags={tags}
            digests={selected}
            allLocked={selectedRows.every((image) => image.splitLocked)}
            selectAllMatching={
              allShown && !acrossPages && matches.length > shown.length
                ? {
                    count: matches.length,
                    onSelect: () => {
                      setChecked(new Set(matches.map((image) => image.digest)));
                      setAcrossPages(true);
                    },
                  }
                : undefined
            }
            clear={() => {
              setAcrossPages(false);
              setChecked(new Set());
            }}
          />
        </div>
      )}
    </>
  );
}
