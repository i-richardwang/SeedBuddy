import { FolderPlus, Images, Trash2 } from "lucide-react";
import { useState } from "react";

import type { ModelTag } from "../../domain/corpus/schema";
import type { Model } from "../../domain/models/schema";
import type { InboxPhoto } from "../../domain/photos/read-model";
import { getModelTags } from "../../functions/corpus";
import { removePhotos } from "../../functions/photos";
import { m } from "../../paraglide/messages";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { useLoadedDialog } from "../../ui/hooks/useLoadedDialog";
import { modelName } from "../../ui/model-names";
import { SelectionBar } from "../../ui/SelectionBar";
import { AddSamplesDialog } from "../corpus/AddSamplesDialog";
import { PlacePhotosDialog } from "../experiments/PlacePhotosDialog";

/** Where the selected inbox photos can go. Mount it beside the table: its dialogs outlive the last photo. */
export function InboxSelectionBar({
  photos,
  experiments,
  models,
  onClear,
}: {
  photos: InboxPhoto[];
  experiments: readonly { id: string; name: string }[];
  models: readonly Pick<Model, "id" | "name">[];
  onClear: () => void;
}) {
  const confirm = useConfirmDestructive();
  const [placing, setPlacing] = useState(false);
  const adding = useLoadedDialog<{
    samples: { model: string; tags: ModelTag[]; photos: InboxPhoto[] };
  }>();
  const count = photos.length;

  return (
    <>
      <SelectionBar
        label={m.inbox_selection()}
        count={count}
        countLabel={m.inbox_selection_count({ count })}
        actions={[
          {
            key: "place",
            icon: Images,
            label: m.inbox_place(),
            disabled: experiments.length === 0,
            disabledReason: m.inbox_place_no_experiments(),
            onClick: () => setPlacing(true),
          },
          {
            key: "samples",
            icon: FolderPlus,
            label: m.corpus_add_menu(),
            disabled: models.length === 0 || adding.loading,
            disabledReason: models.length === 0 ? m.models_empty() : undefined,
            menu: models.map((model) => ({
              key: model.id,
              label: modelName(model),
              onClick: () =>
                adding.show(
                  "samples",
                  async () => ({
                    model: model.id,
                    tags: await getModelTags({ data: { model: model.id } }),
                    photos,
                  }),
                  m.corpus_add_nothing_added(),
                ),
            })),
          },
          {
            key: "remove",
            icon: Trash2,
            danger: true,
            label: m.remove_action(),
            onClick: () =>
              confirm({
                title: m.inbox_remove_selected_confirm({ count }),
                content: m.inbox_clear_description(),
                confirmLabel: m.remove_action(),
                failure: m.inbox_remove_failed(),
                onConfirm: () =>
                  removePhotos({
                    data: { digests: photos.map((photo) => photo.digest) },
                  }),
                onSuccess: onClear,
              }),
          },
        ]}
        onClear={onClear}
      />
      <PlacePhotosDialog
        experiments={experiments}
        photos={photos}
        open={placing}
        onClose={() => setPlacing(false)}
      />
      {adding.last ? (
        <AddSamplesDialog
          model={adding.last.value.model}
          tags={adding.last.value.tags}
          images={adding.last.value.photos.map(({ digest, filename }) => ({
            digest,
            filename,
          }))}
          open={adding.open}
          onClose={adding.close}
        />
      ) : null}
    </>
  );
}
