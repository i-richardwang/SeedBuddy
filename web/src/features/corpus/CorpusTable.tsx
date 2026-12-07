import { Link } from "@tanstack/react-router";
import { ArrowLeftRight, Search, SearchX, Trash2 } from "lucide-react";
import { type ReactNode, useState } from "react";

import { matchesSample, type SampleFilters } from "../../domain/corpus/filters";
import type { SampleOverview } from "../../domain/corpus/read-model";
import type { ModelTag } from "../../domain/corpus/schema";
import type { Model } from "../../domain/models/schema";
import { setSampleSplit } from "../../functions/corpus";
import { m } from "../../paraglide/messages";
import { RowMenu } from "../../ui/ActionsMenu";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { useRouteRefresh } from "../../ui/hooks/useRouteRefresh";
import { Button } from "../../ui/kit/Button";
import { Empty } from "../../ui/kit/Empty";
import { Flexbox } from "../../ui/kit/Flex";
import { Icon } from "../../ui/kit/Icon";
import { Input } from "../../ui/kit/Input";
import { Pagination } from "../../ui/kit/Pagination";
import { PreviewThumb } from "../../ui/kit/PreviewThumb";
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
import { TextLink } from "../../ui/kit/TextLink";
import { OverflowTooltip } from "../../ui/kit/Tooltip";
import { modelName } from "../../ui/model-names";
import { previewSrc } from "../../ui/viewport/picture";
import { DishStatusTag } from "../images/dish-status";
import {
  BoxCount,
  hasQualityNotes,
  ImageQuality,
  ImageStatus,
} from "./image-facts";
import { splitLabel } from "./labels";
import { useRemoveSample } from "./RemoveImageButton";
import { SampleTags, SplitBadge } from "./SampleControls";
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
  const splitAction = useAsyncAction();
  const [busyDigest, setBusyDigest] = useState<string | null>(null);
  const removeSample = useRemoveSample(model);
  const pendingDish =
    model.area === "dish" &&
    images.some((image) => image.dishStatus === "pending");
  const pendingInference =
    hasCurrentVersion &&
    images.some(
      (image) =>
        image.inferenceStatus === "queued" ||
        image.inferenceStatus === "running" ||
        (image.inferenceStatus === null &&
          image.state !== "reviewed" &&
          image.detectionCount === null),
    );
  useRouteRefresh(
    pendingDish ? 5_000 : 10_000,
    pendingDish || pendingInference,
  );
  const { split, filter, tag, q } = filters;
  const hasFilters = Boolean(split || filter || tag || q);
  const clearFilters = () =>
    change({
      split: undefined,
      filter: undefined,
      tag: undefined,
      q: undefined,
    });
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
    const next = new Set(checked);
    for (const digest of digests) {
      if (on) next.add(digest);
      else next.delete(digest);
    }
    setChecked(next);
    if (acrossPages && next.size === 0) setAcrossPages(false);
  };
  return (
    <>
      <Table
        aria-label={m.corpus_images_table({ model: modelName(model) })}
        size="small"
        narrow="cards"
        toolbar={
          images.length > 0 ? (
            <div className="flex flex-1 flex-wrap items-center gap-2">
              <Input
                aria-label={m.corpus_search()}
                className="min-w-44 max-w-72 flex-1"
                placeholder={m.corpus_search()}
                prefix={<Icon icon={Search} size={14} />}
                size="small"
                type="search"
                value={q ?? ""}
                onChange={(event) => {
                  change({ q: event.target.value || undefined });
                }}
              />
              <Select
                aria-label={m.corpus_state_filter()}
                popupWidth="content"
                size="small"
                value={filter ?? "all"}
                options={[
                  { value: "all", label: m.corpus_state_all() },
                  { value: "reviewed", label: m.reviewed_label() },
                  { value: "unreviewed", label: m.to_review_label() },
                  { value: "pendingAi", label: m.corpus_state_pending_ai() },
                ]}
                onChange={(next) =>
                  change({
                    filter:
                      next === "reviewed" ||
                      next === "unreviewed" ||
                      next === "pendingAi"
                        ? next
                        : undefined,
                  })
                }
              />
              <Select
                aria-label={m.image_split()}
                popupWidth="content"
                size="small"
                value={split ?? "all"}
                onChange={(next) =>
                  change({
                    split:
                      next === "val" || next === "train" ? next : undefined,
                  })
                }
                options={[
                  { value: "all", label: m.corpus_all_splits() },
                  { value: "train", label: m.image_split_train() },
                  { value: "val", label: m.image_split_val() },
                ]}
              />
              {tags.length > 0 ? (
                <Select
                  aria-label={m.corpus_tags()}
                  popupWidth="content"
                  size="small"
                  value={tag ?? ""}
                  onChange={(id) => change({ tag: id || undefined })}
                  options={[
                    { value: "", label: m.corpus_all_tags() },
                    ...tags.map((t) => ({ value: t.id, label: t.name })),
                  ]}
                />
              ) : null}
              {hasFilters ? (
                <Button size="small" type="text" onClick={clearFilters}>
                  {m.clear_filters()}
                </Button>
              ) : null}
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
              action={
                hasFilters ? (
                  <Button size="small" onClick={clearFilters}>
                    {m.clear_filters()}
                  </Button>
                ) : undefined
              }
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
            <TableHead className="w-28">{m.image_split()}</TableHead>
            {tags.length > 0 ? <TableHead>{m.corpus_tags()}</TableHead> : null}
            <TableHead className="w-36">{m.corpus_column_quality()}</TableHead>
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
            const dishException =
              model.area === "dish" && image.dishStatus !== "detected";
            const otherSplit = image.split === "train" ? "val" : "train";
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
                  <Flexbox
                    horizontal
                    align="center"
                    gap={8}
                    className="min-w-0 flex-1"
                  >
                    <PreviewThumb src={previewSrc(image.digest)} alt="" />
                    <OverflowTooltip title={image.filename}>
                      <TextLink
                        className="block min-w-0 max-w-80 truncate"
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
                    </OverflowTooltip>
                  </Flexbox>
                </TableCell>
                <TableCell cellLabel={m.status_label()}>
                  <ImageStatus image={image} />
                </TableCell>
                <TableCell
                  cellLabel={m.image_split()}
                  className="whitespace-nowrap"
                >
                  <SplitBadge sample={image} />
                </TableCell>
                {tags.length > 0 ? (
                  <TableCell cellLabel={m.corpus_tags()}>
                    <SampleTags model={model.id} sample={image} tags={tags} />
                  </TableCell>
                ) : null}
                <TableCell cellLabel={m.corpus_column_quality()}>
                  <Flexbox horizontal align="center" gap={4} wrap="wrap">
                    {dishException ? (
                      <DishStatusTag status={image.dishStatus} />
                    ) : null}
                    {(!dishException || hasQualityNotes(image)) && (
                      <ImageQuality image={image} />
                    )}
                  </Flexbox>
                </TableCell>
                <TableCell cellLabel={m.boxes_label()} numeric>
                  <BoxCount image={image} />
                </TableCell>
                <TableCell cellSlot="actions" className="text-end">
                  <RowMenu
                    label={m.item_actions({ name: image.filename })}
                    busy={busyDigest === image.digest}
                    items={[
                      {
                        key: "split",
                        icon: ArrowLeftRight,
                        label: m.corpus_split_to({
                          split: splitLabel(otherSplit),
                        }),
                        disabled: image.splitLocked || splitAction.busy,
                        onClick: () => {
                          setBusyDigest(image.digest);
                          void splitAction
                            .run(
                              () =>
                                setSampleSplit({
                                  data: {
                                    model: model.id,
                                    digest: image.digest,
                                    split: otherSplit,
                                  },
                                }),
                              m.corpus_update_failed(),
                            )
                            .finally(() => setBusyDigest(null));
                        },
                      },
                      { type: "divider" },
                      {
                        key: "remove",
                        icon: Trash2,
                        danger: true,
                        label: m.remove_action(),
                        onClick: () => removeSample(image),
                      },
                    ]}
                  />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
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
    </>
  );
}
