# Interface

SeedBuddy pages compose primitives from `web/src/ui/kit/`. The kit owns control semantics, keyboard behavior, focus, motion, and visual states. Features own the workflow, its data, and the accessible names that describe it.

## Tokens and the page environment

`web/src/styles/app.css` defines the Tailwind v4 theme. Kit styles live in the `components` cascade layer. Callers can adjust layout with utilities.

- Use the system font stack and the 12, 14, 16, 20, 24 and 28 px type scale. Use `Text` and kit headings for typography.
- Choose semantic tokens for text, surfaces, borders, elevation and status. Use chart tokens for data series. Annotation class colors come from `web/src/domain/models/classes.ts` so the editor, image rendering and exports agree.
- Set the color scheme on `html` before paint. Primary, secondary and tertiary text meet 4.5:1 contrast on neutral surfaces in both themes. Status text, danger actions and tooltip content also meet that threshold on their respective backgrounds.
- Use a 4 px spacing grid. Closely grouped toolbar icons use a 2 px gap. Use the `mobile` and `laptop` breakpoints in CSS and their matching media-query hooks for interaction changes. The first client render matches the server markup.
- Use static token names. Feature code uses kit components for surfaces and layout utilities for positioning. Base UI imports belong in the kit. The annotation box layer and image viewport own inline geometry.

## Frames and navigation

| Frame | Responsibility |
| --- | --- |
| `Page` | Centers document and list content at `max-w-7xl`. The wide variant accommodates matrices. |
| `SettingsPage` | Groups account and administrative controls in a column up to 1024 px wide. |
| `Workbench` | Keeps the subject, navigation and inspector mounted while `useStep` preloads adjacent subjects. |

The sidebar links experiments, models and the photo inbox. Its compute indicator links to Workers and summarizes availability, queued inference and failures. Nested pages contribute breadcrumbs. Workbench commands share the page menu through `ImageWorkbenchMenuControls`.

An inspector sits beside the subject on desktop and opens in a drawer on compact screens. A tool such as revision history mounts a `WorkbenchSideView`. Back returns to the underlying inspector with its section state intact. While previewing a revision on compact screens, a nonmodal bottom sheet leaves the canvas available for inspection.

## Composition

- **Forms.** Use `Form.Group` for related editable fields and `Disclosure` for read-only details. Group the inspector with `WorkbenchSection`. Inputs, selects and outlined toggle groups use a resting border in light mode and a filled surface in dark mode. Focus and validation take priority over hover.
- **Selection.** Use a full-row `Checkbox` for independent choices and a named group of `OptionRow` radios for one choice. Tables with multiple bulk actions use `SelectionBar`. Its sticky anchor preserves page geometry. On phones each action has a named icon. On larger screens actions have visible labels and disabled actions can explain their constraint.
- **Overlays.** `CloseButton` provides the shared dismiss control with a 40 px target on panels and dialogs. Use `HelpTip` for short explanations reachable by keyboard. Form dialogs mount a fresh session when opened and retain the form while a write is pending. `RevealOnceDialog` displays a one-time secret and invalidates on close.
- **Async states.** Pending routes show shape-matched skeletons after 200 ms. A page waiting for background work calls `useRefreshOnChange` with a probe that returns a small server stamp, and reloads the route only when the stamp differs from the one its loader returned. Polling pauses in hidden tabs and during navigation. The page ignores late answers after polling stops or its stamp changes. Tabs returning after five minutes away reload once. Use `useAsyncAction` for writes and inline error reporting for modal forms. Persistent problems use `Alert` with error details available on demand. A success toast is appropriate when the result is outside the current view.
- **Destructive actions.** `useConfirmDestructive` confirms the target and invalidates the active route by default. Use `useNavigateAfterWrite` for writes that navigate.

## Workflow contracts

**Photos and samples.** Upload and Photo inbox share one tab strip and one list of staged photos. The inbox supports filename search. A single-photo dialog replaces the current choice. Multi-photo dialogs retain picks across tabs. Unit matching tries an exact filename stem, a unique suffix, then a unique prefix. A removed unit photo can return to the acting user's inbox. Photos selected in the inbox go to a new or existing observation, or to a model's samples, through the same dialogs those pages use, with the selection already staged. A sample workbench opens at `/models/$model/images/$digest`. The `tag`, `show=detection`, `version` and `queue=pending` search parameters preserve review context in shareable links. Back returns to the originating task, pending queue or filtered Samples tab.

**Annotation.** `ImageViewport` preserves the transform across edits and uses relative coordinates for linked views. A whole-image scan opens as an editable candidate. Hold V to compare a redraw with canonical boxes and counts. Enter confirms the image. Mod+S saves a draft or preserves an existing confirmation. Saving a scan as a draft supersedes that scan. Click or drag empty canvas to place a box and press Escape to clear selection. Calibration suggestions have individual decisions. Historical revisions are read-only until restored.

**Experiments.** Active and archived experiments have separate views. An experiment’s settings offer the three ways to take a rate as option rows, with the resulting formula below them; the class choices stay in a disclosure. The experiment page opens its details with the same formula. Recording an observation asks only for a date, photos and an optional note. Treatment and search filters apply before unit pagination. The unit table shows the baseline or the initial count, whichever the experiment uses, and neither for a visible proportion. Every heading, chart and tooltip that shows a ratio takes its name from `rateKind`. The inspector shows manual overrides, exclusions, incomplete coverage, count drops and low detection confidence beside the image. A count in the table carries at most one indicator, the most urgent, and its tooltip lists the rest. Treatment charts share a rate axis and show means with sample standard deviation. Every number in the summary table opens a drawer with the units behind it, those that count first, and each unit links to its workbench on that day. A mark beside n says that units left or joined since the treatment’s previous value; the drawer names them and compares the matched units. The inspector folds a cell’s manual count history below its count. Result versions open from the summary toolbar and the experiment menu in one drawer, which lists, exports, publishes and compares them. Archiving asks for confirmation only when photos would be frozen without a finished reading, and publishing shows the same warning in its dialog. Archived experiments support browsing, publishing result versions, workbook export and long CSV export. Reopening a pinned experiment presents the choice to keep its pin or follow the model default.

**Models.** Versions and training runs have separate tables. Before replacing a default version, show the impact on linked experiments. Sample tags can change in bulk and trained samples retain their split. Tag removal preserves the samples. Review lists each pending image once and checks for changes every ten seconds while a run is active. Active runs link to their image, progress and cancellation action.

**Account and integrations.** The connection dialog provides the workbench MCP address and copyable client commands. API key creation and OAuth consent explain the permissions requested. Consent identifies the signed-in account and offers account switching. A request with no supported permissions offers reconnection guidance and a Deny action.

**Workers.** Installation and enrollment commands match the selected platform. Training identifies the sender and target worker. The desktop app provides worker status and logs in the tray, and offers retry and change-workbench actions when the saved address is offline.

## Language and verification

Keep user-facing copy in the owning Paraglide message bundle under `web/messages/`. Parameterize counts and use locale-aware number and list formatters. Render calendar dates with `Day` and instants with `Timestamp`, which uses UTC until hydration. A trailing ellipsis identifies a command that opens another interaction. Give the resulting dialog and confirmation button their own labels.

Chinese copy distinguishes 姓名 for a person from 名称 for a resource, and 训练划分 for a split from 训练子集 for a training subset. Use 培养状态, 已确认, 草稿 and AI 建议 for the corresponding workflow states.

`make check-web` verifies composition, tokens, kit conventions, message consistency and behavior. Check the light and dark schemes, compact layouts, keyboard focus, reduced motion and pending, empty and error states when reviewing a visual change.
