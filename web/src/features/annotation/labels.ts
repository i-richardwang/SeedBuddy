import { m } from "../../paraglide/messages";
import type { StatusTone } from "../../ui/kit/Status";
import type { LayerKey } from "./layers";
import type { Standing } from "./session";

const STANDING_LABELS = {
  edited: { tone: "warning", label: m.annotation_standing_edited },
  reviewed: { tone: "success", label: m.reviewed_label },
  pending: { tone: "info", label: m.ai_suggestions_label },
  draft: { tone: "warning", label: m.annotation_draft_label },
  detection: { tone: "info", label: m.annotation_standing_detection },
  unread: { tone: "neutral", label: m.not_counted_label },
} as const satisfies Record<
  Standing,
  { tone: StatusTone; label: () => string }
>;

export function standingStatus(standing: Standing) {
  return STANDING_LABELS[standing];
}

const LAYER_LABELS = {
  dish: m.dish_framing,
  boxes: m.annotation_layer_boxes,
  ids: m.annotation_layer_ids,
  checks: m.annotation_ai_checks,
} as const satisfies Record<LayerKey, () => string>;

export function layerLabel(layer: LayerKey): string {
  return LAYER_LABELS[layer]();
}
