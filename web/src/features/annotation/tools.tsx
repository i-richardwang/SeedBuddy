import {
  Circle,
  Hash,
  Redo2,
  ScanSearch,
  Square,
  Trash2,
  Undo2,
} from "lucide-react";

import {
  classColor,
  classCount,
  type Tally,
} from "../../domain/models/classes";
import { m } from "../../paraglide/messages";
import { ActionIcon } from "../../ui/kit/ActionIcon";
import { ColorSwatch } from "../../ui/kit/ColorSwatch";
import { ToggleGroup } from "../../ui/kit/ToggleGroup";
import { ToolbarButton, ToolbarSeparator } from "../../ui/kit/Toolbar";
import { classLabel } from "../../ui/model-names";
import { classShortcut } from "./class-keys";
import { PEEK_KEY } from "./keys";
import { layerLabel } from "./labels";
import type { LayerKey } from "./layers";

export function EditTools({
  modelId,
  classes,
  tally,
  boxClass,
  onClassChange,
  history,
  onUndo,
  onRedo,
  canDelete,
  onDelete,
}: {
  modelId: string;
  classes: string[];
  tally: Tally;
  boxClass: string;
  onClassChange: (name: string) => void;
  history: { canUndo: boolean; canRedo: boolean };
  onUndo: () => void;
  onRedo: () => void;
  canDelete: boolean;
  onDelete: () => void;
}) {
  return (
    <>
      {classes.length > 1 ? (
        <>
          <ToggleGroup
            toolbar
            aria-label={m.annotation_box_class()}
            value={boxClass}
            options={classes.map((name) => ({
              value: name,
              label: m.annotation_named_count({
                name: classLabel(name, modelId),
                count: classCount(tally, name),
              }),
              mark: <ColorSwatch color={classColor(classes, name).hex} />,
              hotkey: classShortcut(classes, name) ?? undefined,
            }))}
            onChange={onClassChange}
          />
          <ToolbarSeparator />
        </>
      ) : null}
      <ToolbarButton
        render={
          <ActionIcon
            icon={Undo2}
            size="small"
            title={m.annotation_undo()}
            tooltipProps={{ hotkey: "mod+z", placement: "bottom" }}
            disabled={!history.canUndo}
            onClick={onUndo}
          />
        }
      />
      <ToolbarButton
        render={
          <ActionIcon
            icon={Redo2}
            size="small"
            title={m.annotation_redo()}
            tooltipProps={{ hotkey: "shift+mod+z", placement: "bottom" }}
            disabled={!history.canRedo}
            onClick={onRedo}
          />
        }
      />
      <ToolbarButton
        render={
          <ActionIcon
            icon={Trash2}
            size="small"
            title={m.delete_action()}
            tooltipProps={{ hotkey: "backspace", placement: "bottom" }}
            disabled={!canDelete}
            onClick={onDelete}
          />
        }
      />
    </>
  );
}

const LAYER_ICONS = {
  dish: Circle,
  boxes: Square,
  ids: Hash,
  checks: ScanSearch,
} as const;

export function LayerControls({
  available,
  layers,
  onLayersChange,
}: {
  available: readonly LayerKey[];
  layers: ReadonlySet<LayerKey>;
  onLayersChange: (layers: Set<LayerKey>) => void;
}) {
  return available.map((key) => {
    const on = layers.has(key);
    const peeks = key === "boxes";
    return (
      <ToolbarButton
        key={key}
        render={
          <ActionIcon
            icon={LAYER_ICONS[key]}
            size="small"
            aria-label={layerLabel(key)}
            title={peeks ? m.annotation_layer_boxes_peek() : layerLabel(key)}
            tooltipProps={peeks ? { hotkey: PEEK_KEY } : undefined}
            pressed={on}
            onClick={() => {
              const next = new Set(layers);
              if (on) next.delete(key);
              else next.add(key);
              onLayersChange(next);
            }}
          />
        }
      />
    );
  });
}
