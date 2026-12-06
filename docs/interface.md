# Interface

UI primitives live in `web/src/ui/kit/` (built on Base UI). Component `.css` files (`ui-*` classes) sit in the CSS `components` cascade layer so caller layout utilities override without specificity hacks.

## Tokens and the page environment

`web/src/styles/app.css` clears Tailwind's default palette, type scale, radii, shadows, easings, breakpoints, and animations so only semantic tokens exist:
- **Colors**: `fg`, `canvas` / `container` / `elevated` / `spotlight`, `fill`, `border`, `primary`, status tones (with dedicated WCAG AA `-text` variants), brand greens, and `--color-chart-1`..`--color-chart-8`, redefined under `.dark` on `<html>` (set pre-paint).
- **Type scale**: `12 / 14 / 16 / 20 / 24 / 28` (`xs` / `base` / `lg` / `xl` / `2xl` / `3xl`; no `13px` `--text-sm`).
- **Exception**: Annotation class colors live as hex in `web/src/domain/models/classes.ts` (shared with server rendering and exports).
- **Breakpoints**: Only `mobile:` (`--breakpoint-mobile`) and `laptop:` (`--breakpoint-laptop`, also read in JS via `useIsCompact`).
- **Static names & craft**: Never concatenate token names dynamically. `web/test/tokens.test.ts` enforces zero unused tokens, zero undefined variables, full dark-mode coverage, dark shadow/mask polarity, WCAG AA (≥ 4.5:1) contrast for semantic text, tinted surfaces, danger buttons (`--color-on-error` on `--color-error`), and tooltips in both themes, and no dynamic names. `web/test/kit-craft.test.ts` guards `src/ui/kit/*.css` against raw colors, raw font sizes/radii, synthetic `bold`/`italic`, `transition: all`, `--duration-*` tokens and kit transition durations > 300 ms, `overflow-wrap: anywhere`, `@layer base !important`, and `fg` tokens used on borders or backgrounds.

## Pages and interaction ownership

- **Page frames**: `Page` (documents/lists, centered `max-w-7xl` by default or `wide` for wide matrix tables), `Workbench` (edge-to-edge inspection/editing; `useStep` keeps the frame mounted while preloading adjacent subjects), and `SettingsPage` (`max-width: 1024px`).
- **Data & mutations**: Pending routes render shape-matched skeletons after 200 ms. Polling skips ticks during navigation and refreshes tabs hidden ≥5 min. Mutations go through `useAsyncAction` (global error toasts by default, or `{ report: "inline" }` for modal forms) / `useConfirmDestructive` (auto-invalidating the active route unless `invalidate: false`); writes that navigate use `useNavigateAfterWrite`.
- **Viewport**: `ImageViewport` preserves one transform across edits, resolves effective scale before wheel anchoring, and shares relative coordinates across linked viewports.
- **Annotation workbench**: Whole-image scans open as editable candidates. Hold V on a redraw to inspect the canonical boxes and counts. Release V to resume saving, confirming or rejecting the redraw. Enter confirms the image. Mod+S saves work and leaves an unverified image as a draft. Saving a scan as a draft closes its overlay. Click empty canvas to place a box, drag to draw its extent, or press Escape to clear selection. Calibration suggestions have individual decisions. Selecting a historical revision previews its boxes read-only before restore. Closing history returns to the draft. The default review queue lists each pending image once.
- **Experiments**. Active and archived experiments have separate list views. The experiment header links its recognition model and shows its effective version. Model pages link back to experiments and preview the impact of changing the default. The list can filter by model and sort by creation or last observation. The unit matrix filters by treatment or search query before server pagination, displays event status on empty days, and marks incomplete manual or detector coverage. Every observation day opens in the inspector, with manual entry and photo assignment available on eligible active days. Manual overrides and exclusions are visible beside the image. The summary switches between counts and rates and shows treatment means and sample SD across observations. Archived experiments keep browsing and workbook export available. Reopening a pinned experiment offers the choice to follow the model default or retain the pin.
- **Model tabs**. Versions and training lists published versions and training runs in separate tables. Import version accepts a ZIP or the manifest, weights and optional history files together. Make current enables automatic counting, and replacing an existing default previews impact in the version comparison drawer. Training shows confirmed training and validation counts for the selected tags. Review shows pending AI suggestions, task history in a detail drawer, and active runs. Each active run links to its image and shows region progress, last activity, and an action to cancel the run after confirmation. Review polls every ten seconds while a run is active. The empty queue links to Integrations. The training table shares one refresh timer across rows. In Samples and annotations, use Add samples to upload photos, select a linked experiment or import a ZIP archive. Filter by split, review state, tag or filename. Image navigation preserves those filters. Select rows to change tags, assign a split, or remove samples together. Split changes report how many samples changed and how many were locked or removed. The tag manager shows sample counts and asks for confirmation before removing a tag. The sample actions menu exports the current tag or the whole archive. Linked experiments shows version bindings and lifecycle status.
- **Sample workbench**. Open a sample at `/models/$model/images/$digest`. The inspector edits tags and splits. An image used for training stays locked to training. The `tag` parameter limits navigation, `show=detection` opens the overlay, `version=<id>` selects detections from that model version and `queue=pending` steps through pending AI reviews. Returning opens the originating review task, the pending queue, or the filtered Samples tab, in that order.

Photo Inbox appears above the scrollable experiment group in the workbench sidebar. The observation picker searches the signed-in user’s photos by filename and supports selecting multiple photos. Unit matching tries an exact filename stem, then a unique suffix, then a unique prefix. Removing a photo from a unit offers to return it to the acting user’s inbox.

Integrations exposes the workbench MCP address and copyable Claude Code and Codex commands inside the “Connect MCP client” dialog alongside connected MCP clients and API keys. The API key dialog and OAuth consent screen explain each permission, and consent displays the signed-in account with a switch-account path. If the client requests no supported permissions, the consent screen explains how to reconnect and leaves Deny available.

The sidebar compute indicator links to Workers and shows queued or failed inference alongside worker availability. Workers offers installation and enrollment commands tailored to macOS, Linux with CUDA, and Windows. Training shows the sender and target worker. Desktop offers retry and change-workbench actions when the saved address is offline, with worker status and logs available from the tray.

## Composition

Outside `web/src/ui/kit/`, `bun run architecture:check` (`web/scripts/composition.ts`) rejects:
- Direct `@base-ui/react` imports
- Typography (`text-*`, `font-*`) or surface (`rounded-*`, `shadow-*`) utilities — use `Text` and kit components
- Stock Tailwind breakpoints (`sm:`..`2xl:`) or raw `px`/`#hex` arbitrary values
- Inline `style` props (allowed only in `box-layers.tsx` and `ImageViewport.tsx`)

Conventions:
- **Feedback**: Use success toasts only when the result is not visible in place. Persistent states use `Alert` (raw errors folded in `detail`). Irreversible actions require `useConfirmDestructive` (toggling an image's unclear flag applies immediately).
- **Dialogs**: Input dialogs use `FormDialog` (undismissible while `busy`, fresh mount on open); one-time secrets use `RevealOnceDialog` and invalidate on close.
- **i18n**: All copy goes through Paraglide (`web/messages/`, parameterized messages only; `web/test/product-words.test.ts` blocks code identifiers). Format values with `formatList`, `numbers.ts`, `Day` (timezone-invariant), `Timestamp` (UTC until hydration), and `formatAge`.
  - Chinese copy: 姓名 (person) vs 名称 (resource), 训练划分 (training split) vs 训练子集 (training subset), 培养状态 (culture status), 已确认 (confirmed), 草稿 (draft), AI 建议 (pending suggestions).

Verify UI changes with `make check-web`, light/dark themes, mobile width, and pending/empty/error states (SSR markup must match the first client frame; reduced motion preserves spinners).
