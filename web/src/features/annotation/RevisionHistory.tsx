import { History, RotateCcw, Sparkles, Upload, User } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type {
  AnnotationInstance,
  AnnotationRef,
} from "../../domain/annotation/schema";
import { businessFailureSchema } from "../../domain/errors";
import {
  getAnnotationHistory,
  getAnnotationRevision,
  restoreAnnotation,
} from "../../functions/review";
import { m } from "../../paraglide/messages";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Alert } from "../../ui/kit/Alert";
import { Block } from "../../ui/kit/Block";
import { Button } from "../../ui/kit/Button";
import { Empty } from "../../ui/kit/Empty";
import { Flexbox } from "../../ui/kit/Flex";
import { Icon } from "../../ui/kit/Icon";
import { useIsCompact } from "../../ui/kit/mediaQuery";
import { Skeleton } from "../../ui/kit/Skeleton";
import { Status } from "../../ui/kit/Status";
import { Tag } from "../../ui/kit/Tag";
import { Text } from "../../ui/kit/Text";
import { toast } from "../../ui/kit/Toast";
import { formatCount } from "../../ui/numbers";
import { WorkbenchSideView } from "../../ui/shell/Workbench";
import { Timestamp } from "../../ui/Timestamp";
import { isOwnedKey } from "./keys";

const SOURCE = {
  human: { label: m.annotation_history_human, icon: User },
  import: { label: m.annotation_history_import, icon: Upload },
  revert: { label: m.annotation_history_revert, icon: RotateCcw },
};

export function RevisionHistory({
  reference,
  head,
  dirty,
  previewId,
  onPreview,
  onClose,
  onRestore,
}: {
  reference: AnnotationRef;
  head: string | null;
  dirty: boolean;
  previewId: string | null;
  onPreview: (
    preview: { id: string; instances: AnnotationInstance[] } | null,
  ) => void;
  onClose: () => void;
  onRestore: () => void;
}) {
  const compact = useIsCompact();
  const [rows, setRows] =
    useState<Awaited<ReturnType<typeof getAnnotationHistory>>>();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const action = useAsyncAction();
  const previewAction = useAsyncAction();
  const confirm = useConfirmDestructive();
  const request = useRef(0);
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  // Ending a preview invalidates outstanding revision reads.
  useEffect(() => {
    if (previewId !== null) return;
    request.current++;
    setPreviewingId(null);
  }, [previewId]);
  // Desktop Escape leaves the preview first, then history. The compact drawer owns Escape.
  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (
      compact ||
      event.defaultPrevented ||
      event.repeat ||
      event.key !== "Escape" ||
      isOwnedKey(event.target)
    )
      return;
    event.preventDefault();
    if (previewId !== null) {
      onPreview(null);
    } else {
      onClose();
    }
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onEscape(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
  const select = async (id: string) => {
    const token = ++request.current;
    if (id === previewId) {
      setPreviewingId(null);
      onPreview(null);
      return;
    }
    setPreviewingId(id);
    try {
      const result = await previewAction.run(
        () => getAnnotationRevision({ data: { ...reference, revisionId: id } }),
        m.annotation_history_load_failed(),
        { invalidate: false },
      );
      if (token === request.current && result.ok && result.value)
        onPreview({ id, instances: result.value.instances });
    } finally {
      if (token === request.current) setPreviewingId(null);
    }
  };
  const load = useEffectEvent(async () => {
    const result = await action.run(
      () => getAnnotationHistory({ data: reference }),
      m.annotation_history_load_failed(),
      { invalidate: false },
    );
    if (result.ok) setRows(result.value);
    setFailed(!result.ok);
  });
  useEffect(() => {
    void load();
  }, [attempt]);

  return (
    <WorkbenchSideView
      title={m.annotation_history()}
      previewing={previewId !== null}
      onBack={onClose}
    >
      <Flexbox gap={12}>
        {dirty ? (
          <Alert type="warning" title={m.ai_save_edits_first()} />
        ) : null}
        {failed ? (
          <Alert
            type="error"
            title={m.annotation_history_load_failed()}
            action={
              <Button
                size="small"
                onClick={() => setAttempt((count) => count + 1)}
              >
                {m.retry_action()}
              </Button>
            }
          />
        ) : !rows ? (
          <Flexbox gap={8}>
            {[0, 1, 2].map((item) => (
              <Block key={item} variant="filled" padding={12} gap={8}>
                <Flexbox horizontal align="center" justify="space-between">
                  <Skeleton.Text width="7em" />
                  <Skeleton.Text size="xs" width="5em" />
                </Flexbox>
                <Skeleton.Text size="xs" width="12em" />
                <Skeleton.Text size="base" width="16em" />
              </Block>
            ))}
          </Flexbox>
        ) : rows.length === 0 ? (
          <Empty icon={History} title={m.annotation_history_empty()} />
        ) : (
          <ol className="flex flex-col gap-2">
            {rows.map((row) => {
              const current = row.id === head;
              const previewing = row.id === previewId;
              const loadingPreview = previewingId === row.id;
              const actor =
                row.actorName ??
                (row.source === "human" || row.source === "revert"
                  ? m.deleted_user()
                  : null);
              const fromAi = row.source === "human" && !!row.changesetId;
              const meta = fromAi
                ? { label: m.annotation_history_ai, icon: Sparkles }
                : SOURCE[row.source];
              return (
                <li key={row.id}>
                  <Block
                    variant={previewing ? "outlined" : "filled"}
                    padding={12}
                    gap={8}
                    className={
                      previewing
                        ? "border-primary-border"
                        : "border border-transparent"
                    }
                  >
                    <Flexbox
                      horizontal
                      align="center"
                      justify="space-between"
                      gap={8}
                    >
                      <Flexbox horizontal align="center" gap={8} wrap="wrap">
                        <Text
                          as="span"
                          type={fromAi ? "warning" : "secondary"}
                          className="inline-flex items-center"
                        >
                          <Icon icon={meta.icon} size={14} />
                        </Text>
                        <Text weight="medium">{meta.label()}</Text>
                        {current ? (
                          <>
                            <Status tone={row.complete ? "success" : "warning"}>
                              {m.annotation_history_current()}
                            </Status>
                            {!row.complete ? (
                              <Tag size="small" color="warning">
                                {m.annotation_draft_label()}
                              </Tag>
                            ) : null}
                          </>
                        ) : (
                          <Tag size="small">
                            {row.complete
                              ? m.reviewed_label()
                              : m.annotation_draft_label()}
                          </Tag>
                        )}
                      </Flexbox>
                      <Text as="span" size="xs" type="tertiary">
                        <Timestamp value={row.createdAt} />
                      </Text>
                    </Flexbox>
                    {(actor || row.changesetTitle) && (
                      <Text size="xs" type="secondary">
                        {[actor, row.changesetTitle]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                    )}
                    <Flexbox horizontal align="center" gap={8} wrap="wrap">
                      <Text
                        as="span"
                        size="xs"
                        type="secondary"
                        className="tabular-nums"
                      >
                        {m.annotation_history_boxes({
                          count: formatCount(row.boxCount),
                        })}
                      </Text>
                      {row.addedCount > 0 ? (
                        <Text
                          as="span"
                          size="xs"
                          type="success"
                          className="tabular-nums"
                        >
                          +{formatCount(row.addedCount)}
                        </Text>
                      ) : null}
                      {row.updatedCount > 0 ? (
                        <Text
                          as="span"
                          size="xs"
                          type="warning"
                          className="tabular-nums"
                        >
                          ~{formatCount(row.updatedCount)}
                        </Text>
                      ) : null}
                      {row.removedCount > 0 ? (
                        <Text
                          as="span"
                          size="xs"
                          type="error"
                          className="tabular-nums"
                        >
                          −{formatCount(row.removedCount)}
                        </Text>
                      ) : null}
                    </Flexbox>
                    {!current ? (
                      <Flexbox horizontal align="center" gap={8} wrap="wrap">
                        <Button
                          size="small"
                          type={previewing ? "primary" : "default"}
                          aria-pressed={previewing}
                          loading={loadingPreview}
                          disabled={previewingId !== null && !loadingPreview}
                          onClick={() => void select(row.id)}
                        >
                          {previewing
                            ? m.history_preview_exit()
                            : m.history_preview()}
                        </Button>
                        <Button
                          size="small"
                          type="text"
                          icon={RotateCcw}
                          disabled={dirty || previewingId !== null}
                          onClick={() =>
                            confirm({
                              title: m.annotation_history_restore(),
                              content:
                                m.annotation_history_restore_description(),
                              confirmLabel: m.annotation_history_restore(),
                              failure: m.annotation_history_restore_failed(),
                              onConfirm: async () => {
                                try {
                                  await restoreAnnotation({
                                    data: {
                                      ...reference,
                                      revisionId: row.id,
                                      expectedRevisionId: head,
                                    },
                                  });
                                  onRestore();
                                } catch (error: unknown) {
                                  const failure =
                                    businessFailureSchema.safeParse(error);
                                  if (
                                    failure.success &&
                                    failure.data.code === "annotation_conflict"
                                  ) {
                                    toast.error(
                                      m.annotation_history_conflict(),
                                    );
                                    setAttempt((count) => count + 1);
                                    return;
                                  }
                                  throw error;
                                }
                              },
                            })
                          }
                        >
                          {m.annotation_history_restore()}
                        </Button>
                      </Flexbox>
                    ) : null}
                  </Block>
                </li>
              );
            })}
          </ol>
        )}
      </Flexbox>
    </WorkbenchSideView>
  );
}
