import type { ApiScope } from "../../domain/auth/integrations";
import { m } from "../../paraglide/messages";

const API_SCOPE_LABELS = {
  experiments: m.api_key_scope_experiments,
  annotation: m.api_key_scope_annotation,
  models: m.api_key_scope_models,
} as const satisfies Record<ApiScope, () => string>;

export function apiScopeLabel(value: ApiScope): string {
  return API_SCOPE_LABELS[value]();
}

const descriptions = {
  annotation: m.api_scope_annotation_detail,
  experiments: m.api_scope_experiments_detail,
  models: m.api_scope_models_detail,
} satisfies Record<ApiScope, () => string>;

export function apiScopeDescription(scope: ApiScope) {
  return descriptions[scope]();
}
