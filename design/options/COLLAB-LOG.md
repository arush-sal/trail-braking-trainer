# Claude x Codex collaboration log (UI design options)

Codex CLI `codex-cli 0.175.0`, run as `codex exec -s read-only` from the `ui-design` worktree. Codex did not
modify any files. Raw outputs were kept in the session scratchpad (`codex/step*.md`).

Setup note: the brief's reference screenshot folders did not exist, so Claude recaptured them with Playwright
(trailbraking.uk Main/Device/Train/History/Guide, and our five current views at 1440px) before asking Codex.

## Step 1: Claude brainstorm (8 directions)
Paddock grid (refined reference), Pit Wall console, Cockpit dash / wheel display, Timing-sheet print, Radio
focus mode, Broadcast TV overlay, Livery stripes, Signal-chain routing (pedal -> axis -> channel node graph).

## Step 2: Codex independent directions (5)
Codex received the brief plus screenshots of the reference Device and Train views and our Device and Train views.
It proposed:
- **Paddock Workbench:** the reference's clarity, but darker.
- **Pit Wall:** an engineer console with a timing tower.
- **Rally Roadbook:** numbered pace-note instructions.
- **Endurance Radio:** a mixing desk with channel strips and a transport bar.
- **Scrutineer's Ledger:** ruled setup sheets and a report.

## Step 3: Merge and pick
We picked these five, chosen to differ as much as possible:
1. Paddock (both lists).
2. Pit Wall (both lists).
3. Cockpit (Claude).
4. Pace Notes (Codex's Roadbook merged with Claude's radio focus mode).
5. Timing Sheet (Codex's Ledger merged with Claude's print sheet).

Dropped:
- Broadcast overlay: decorative chevrons and a contrast risk.
- Livery: decoration, not a layout idea.
- Signal chain: a Device-only idea, so it was folded into Pit Wall's equipment rows.
- Endurance Radio: its channel strips overlap Cockpit's pedal columns.

## Step 4: Codex critique of token plans
What Codex said, and what we changed in response (SPECS v2):

| Option | Codex finding | Change |
|---|---|---|
| Paddock | Card grid risks looking like a generic dashboard. Pale text on brake-filled buttons is 2.17:1 (fails). State and Stop must come before the charts. | Cards are kept only for the calibration instruments. Train gets one continuous session strip. Core becomes a badge plus a disclosure. Filled accent buttons use #121821 labels. |
| Pit Wall | Rule #2B4C63 is only 1.67:1, too weak for control boundaries. Condensed type everywhere reads as a trading terminal. A bottom bar cannot carry the primary warning. | Control boundaries use #557C96 (3.40:1). Condensed type only for headings and numerals, with a 15-16px body. State, faults and Stop go at the top of the tower. The status bar is secondary. |
| Cockpit | Risk of motorsport cosplay. LED colours alone don't tell states apart. The state block must fit SOURCE_LOST. Steering needs a centred, signed instrument. | Shallow bezel with no glow, texture or chasing lights. LEDs always paired with signed deviation text and a position marker. Responsive state type. Signed steering dial. |
| Pace Notes | Best product fit. Too much whitespace would recreate the long scroll. Yellow fills need dark labels. A 96px minimum hero is too big at 390px. | Setup moved into compact accordion stations. #10221D labels on yellow fills. Hero uses `clamp()`. The next note is visually subordinate. |
| Timing Sheet | Rule #4A5057 is only 1.82:1. Faux stamps and paper texture would weaken it. Start and Stop must not be buried in a table. | Essential rules use #7A838D (3.86:1). No stamps or texture. Prominent session strip. Full light-theme token set. |
| All | Validate Device and History, not only Train. Don't flood assistive tech with frame updates. | Device, Train and History all built at full fidelity. Live regions are `aria-live="off"`. |

## Step 4b/4c: Component and motion-library check
The owner added two requirements mid-task: shadcn/ui-ecosystem components, and the motion/graphics library
list. The first attempt hung on stdin and was killed. Codex then ran again with stdin closed.

Codex findings:
- Allocation is sensible. Make Pixi conditional on profiling (SVG plus decimation first). Skip postprocessing. Keep 3D on Device only, procedural, with no Draco/KTX2 loaders (avoids blob workers and WASM).
- Prefer shadcn charts on Recharts over `@tremor/react`, which declares React 18 peer dependencies.
- CSP:
  - Radix Select, ScrollArea and modal scroll-lock inject `<style>`. So do shadcn `ChartStyle`, Sonner and Motion `popLayout`.
  - Client-side React `style` props are CSSOM writes, so they are allowed.
  - Pixi needs its `pixi.js/unsafe-eval` adapter.
- Stock Magic UI Border Beam, Number Ticker and Blur Fade depend on `motion`. Port them to CSS or anime.js instead of adding a second scheduler.
- 60 Hz rule:
  - Keep acquisition and session state independent of React and of animation.
  - Never trigger sound or state changes from animation completion.
  - Suspend decorative rendering while a round is ACTIVE.
  - Animate only retrospective counters, never the live pedal readings.

Applied: these points shape each option's component map and build-feasibility note in OPTIONS.md. The mockups
already use CSS-only wow effects.

## Step 5: Build
Five builders worked in parallel from one shared content inventory, one shared `app.js` runtime and the v2
specs. Each one iterated against Playwright screenshots, including automated checks for page overflow, inline
styles and console errors.

## Step 6: Codex review of rendered output
Each option was reviewed in its own Codex run, which read the option's HTML and CSS plus its four screenshots.
Each run returned a verdict and its top 6 fixes. All five runs said "revise before approval". The direction was
not in question; the problems were accessibility and data consistency.

| Option | Verdict (short) | Top fixes | Changes we made |
|---|---|---|---|
| 01 Paddock | Polished and motorsport-specific; ACTIVE and Stop dominant. | Control borders 2.3-2.6:1; steering phase controls missing; suggestion contradicts tolerance data; data-table and metric-detail switches empty; chart text about 5px at 390; "source" link points to itself. | All applied: borders #7383A3; full per-channel phase rows; all rounds >= 0.96; hidden panels via aria-controls; mobile SVG; reference disclosure. |
| 02 Pit Wall | Distinctive, no SaaS cliches; ACTIVE and Stop dominant. | Range and secondary borders about 1.8:1; focus rings clipped; tower too long at 390; long gamepad names clip "Learn button"; empty switches; suggestion contradiction. | All applied: #6A93AE and #557C96; inset option ring; timing rows collapsed into a disclosure at 900px and below; ellipsis plus full name; panels; data fixed. |
| 03 Cockpit | Strong, distinctive; state and Stop not grouped. | Keys moved under the state; slider 2.17:1 and option focus; suggestion contradiction; static phase table; History column clipped; SOURCE_LOST wrapping. | All applied: keys under the state at every width (Stop bottom 787px at 390x844); 3:1 edge token; per-phase accordion editor; `.gear.long` sizing. |
| 04 Pace Notes | Strong; the instruction dominates. | Stop too small; suggestion and "single phase" contradictions; border and focus contrast; chip too large at 390; waveform "future" bars mislabelled. | All applied: 64px Stop wider than Pause; data and N/A reason fixed; --control borders; compact chip; legend now names the target as the outline. Snapshot also set to 18% / 21%. |
| 05 Timing Sheet | Distinctive identity. | Stop below the fold at 390; snapshot disagreed with the drill; rule and focus contrast; phase editor; empty Device column; tiny charts at 390. | All applied: Stop right under the state; traces recomputed from 60*(1-u)^2; --rule-strong; per-channel phase rows; capture state; scrollable chart regions. |

Points we deliberately did not follow:
- **Recommendation confirm.** Codex asked for the "Apply to next session" confirm to start hidden. We kept it open in the static mockups so it shows in the screenshots. An HTML comment marks that it starts hidden in the app.

Claude's own fixes:
- The content inventory said "target brake 31%" at 2.4 s. The drill's own easeOut curve gives 18% there, so every option now shows target 18%, you 21%, +3 pp.
- The shared `app.js` gained an aria-controls reveal for switches.
- A final Playwright pass over all five options reports no console errors, no overflow and no inline styles. All five use the identical shared `app.js`.

---

# Round 2: Cockpit v2 (`design/cockpit-v2/`)
The owner picked **Cockpit (option 3)**. They loved the idea and the design language, but said the colour, layout
and typography "need heavy working", and they liked Pace Notes' colour scheme and typography.

## v2 step 1: hue pick
Claude rendered three tonal environments, each as swatches plus a mini dash crop, with contrast computed for every
pair (`cockpit-v2/hue-study/`):
- A: night forest teal-green;
- B: Alcantara warm graphite-brown;
- C: midnight indigo.

All three pass AA, with essential edges at 3.95:1 or better.

Codex picked **B Alcantara**:
- It gives the dash a material character.
- LED green keeps clear ownership of "on target"; a green environment (A) dilutes it.
- Indigo (C) pulls steering blue into the background and feels like a conventional dashboard.

Codex's tweaks, all adopted:
- signal `#FFD078` (gold reserved for "what to do now");
- throttle moved to teal `#70D7CC`, separating it from LED green and, under protanopia/deuteranopia, from coral brake;
- steering `#A8BFF2`;
- essential line `#80705C` (3.28:1) and edge `#96836B` (4.30:1); the old `#3E342A` is kept for decorative dividers only;
- a cream state word rather than green, so green only ever means on target.

## Owner decision mid-planning: Pace Notes structure wins
The owner compared the two Train screens side by side and judged Pace Notes' usability far higher, so v2 is built
on Pace Notes' structure:
- a large chart with axes as the working surface;
- a Next cue;
- an Inputs panel beside the chart;
- a keycap row with feedback beside it;
- numbered collapsible setup sections;
- a gutter rail.

Cockpit is folded in as accents: the LED strip, the pedal gauge with target notch, the wheel dial, instrument
finish, keycaps, the light-sequence countdown and the live simulation. The first Codex plan critique was stopped
and re-run with this feedback.

## v2 step 2: Codex critique of the plan
| Codex finding | Change |
|---|---|
| A 170px hero is too small; give a height budget | Budget at 1440x900: header + notice 88, top 20, hero 210 max, gap 16, chart + inputs 370, gap 16, keys 76, bottom 24 = 820px. Screenshots must prove it. |
| Five F1 pairs don't map onto a 3 s countdown with 15 LEDs | Three groups of five light at 3 / 2 / 1 and all go out at 0. The session clock drives state; animation never gates ACTIVE. |
| Cut the pulsing PAUSED, the metric tickers and the whole-dash dimming; flashing overlap risks WCAG 2.3.1 | Static paused state; the debrief uses a short stagger with no tickers; overlap is steady red end LEDs plus text, with no flashing. |
| The 0-100 axis can't honestly show signed steering | Separate steering lane, -100..+100, labelled provisional. |
| 390px: 44px targets, safe area, More sheet, banner stays visible | Sticky bottom keycap bar (Pause/Resume and STOP at 48px, More sheet), `env(safe-area-inset-bottom)`, gutter hidden. |
| Hero: SVG baseline, 3D only as enhancement, and it must explain calibration | SVG rig baseline. three.js is lazy (IntersectionObserver), off under reduced motion or without WebGL2, capped DPR 1.5, suspended offscreen, context-loss handled, no shadows or postprocessing. The pedal highlights and shows a travel arc during range capture. |
| One clock for instruction, Next, notch, pill, waveform and audio; collision-free riding labels | Single `performance.now()` session clock; collision avoidance on the labels. |
| CSP: test the vendored builds; no import maps; `setSize(..., false)` | Claude scanned the vendored anime.js v5.0.1: no `<style>` injection or `eval`. three r187's only `blob:` uses are on loader paths, which procedural geometry never touches. Relative ESM imports, no import map. |
| A11y: decorative LEDs hidden, values not announced per frame, a chart text summary, a labelled reviewer dock, shortcuts ignored in fields | All are in the build spec. |
| Main autoplay needs a pause control (WCAG 2.2.2) | Added. |

## v2 build
- **Phase A:** foundation, Train, Main and Guide.
- **Phase B, in parallel:**
  - Device "Rig setup", with an SVG rig plus a lazy three.js rig;
  - History "Debrief".

Claude's own review, before Codex, found these problems and had them fixed:
- Train sample toasts leaked onto Device.
- The reviewer dock overlapped content. It moved to the bottom-right and into the Menu sheet at 390.
- The countdown showed a negative elapsed time ("-1.5 s"). It now reads "Starts in 1.5 s".
- Main had a duplicate "0" axis label and an ALL-CAPS eyebrow.

Claude also bundled the 3D rig with esbuild (three tree-shaken), cutting it from about 420 kB to 140 kB gzipped.

## v2 step 3: Codex screenshot review
The first attempt hit Codex's usage limit (it resets at 23:05) and was retried after the reset.

**Verdict:** "It impresses: Alcantara, typography, keycaps and the large Train chart create a distinctive, usable
cockpit. The visual language is coherent, but behavioural promises and accessibility gaps keep it from feeling
finished. The rebuilt `js/dash.js` is structurally coherent."

| # | Codex fix | Applied |
|---|---|---|
| 1 | Label simulated operation everywhere | "Prototype: simulated input" badge in the header and nav sheet; "Simulated" badges on the Train inputs, the Device readout, device badges, calibration columns and GT7; History says "Prototype: sample session, simulated". |
| 2 | Controls must match their promises | False "saved" / "applies next round" confirmations reworded to "Prototype: ... in the app this would ...". **Learned key bindings are now wired** into the session (rebinding Stop to X makes X abort and Esc do nothing). Source choice is labelled a demonstration, and Setup notes that only one drill is simulated. |
| 3 | Missing drill-editor controls | Every phase has Duration plus Brake and Steering groups (Active switch, start, end, curve, intensity). Inactive channels are disabled with "off = released at 0" or "off = centred". |
| 4 | Screen-reader chatter | One polite status, at most every 2 s and only when the rounded values change. State changes are announced immediately, source loss once as an alert, and range capture only at start and at Stop. |
| 5 | Focus invisible on gold fills (~1.2:1) | A dark inset ring plus an outer gold ring on every gold or danger fill. |
| 6 | 390 hero too tall; targets under 44px | Compact hero (current chip and a thin phase bar). The chart and the whole brake row fit above the sticky bar at 390x844. Targets are at least 44px. |
| 7 | Wrong History N/A reason | Steering phase-boundary error now has values (R3.1 4.4 pp). The only N/A is "Relative coordination (brake vs throttle): N/A - throttle is not in this drill". |
| 8 | Motion fidelity | A 120 ms "lights out" blackout before deviation mode; the edge uses 200 ms `cubic-bezier(.22,1,.36,1)`; the badge is a real 150 ms cross-fade. |
| 9 | CSP not demonstrated | Claude added an enforcing `<meta http-equiv="Content-Security-Policy">`. A Playwright check across all views, the session start and the 3D rig shows **zero violations**. |
| 10 | DESIGN.md accuracy; rig separation | DESIGN.md corrected (filled state badge, green's meaning scoped to live data, 44px only at 640px and below, the enforced CSP and simulated labelling). The rig gets a rim light, a lighter floor, unlit coral and teal pedal faces with B and T letters, and a gold capture border. |

Also done: during COUNTDOWN the simulated brake ramps toward the 60% "get ready" hold, instead of reading 0%.

**Incident:** a builder accidentally truncated `js/dash.js`. It was rebuilt by replaying every recorded edit. The
History builder confirmed all of its edits are present, and all verify scripts pass. Codex reviewed the rebuilt
file and found it coherent.

---

# Round 3: Cockpit v3 (`design/cockpit-v3/`, v2 kept intact)
## Owner feedback on v2
1. Remove "Your rig, live"; three.js is dropped.
2. The Alcantara colour scheme is out. Return to Pace Notes' scheme and add two alternates behind a live theme switcher.
3. **The main fix:** v2 is too cramped and too wordy. It needs breathing room, half the words, one focal point per screen, and progressive disclosure.
4. Keep the calibration panels, with more space and an Advanced disclosure.
5. Commands and settings feel daunting. Make them welcoming: summaries plus Customize, and a 3-step Device flow.
6. Strip the Train hero to the minimum.

The owner then twice refined the stage indicator:
- First: keep it, but as a self-explaining stepper.
- Then: hide it when idle, and while a session runs show only the current stage, fused with the state badge.

## v3 themes (Claude, with contrast computed)
All are CSS custom-property themes on `html[data-theme]`. In each, text is >= 4.5:1 on bg, surface and raised; essential lines >= 3.6:1; dark text on every fill >= 4.5:1.

| Theme | Surfaces | Accent |
|---|---|---|
| **pace** (default) | Pace Notes deep green | yellow note `#F3D76B` |
| **slate** | cool blue-grey | amber `#F4C66E` |
| **charcoal** | near-neutral | apricot `#F2B872` (not black plus acid) |

Every theme keeps the channel colours (coral, blue, teal) and the red/amber/green LED semantics.

## v3 step 1: Codex critique of the plan
| Codex finding | Change |
|---|---|
| The six-key row is still clutter during a round | Only Pause and Stop stay in the hero; Start, Resume, Complete and Skip move to a "More" menu (keys still work). |
| Hide the unused throttle; move the waveform into a disclosure; remove chrome where spacing suffices; say exactly which badges survive | Throttle is hidden unless it is in the drill or the overlap demo. The waveform, legend and values sit under "Chart details". The header has exactly two chips: source and Simulated. |
| Device: sections, not a wizard; show only the selected source's details; capture progress and Stop/Cancel; no nested disclosures | Spec updated to match. |
| Summaries must be specific and reflect current settings | Adopted Codex's wording: "Keys: G start, Space pause/resume, Enter complete, S skip, Esc stop." with **Customize keys**, "Voice commands off." with **Set up voice**, and so on. |
| Esc closes a sheet vs Esc stops the session | Esc closes an open sheet or popover first. |
| Keep the v2 safeguards (provisional steering, calibration direction, source-loss alerts); errors must stay persistent and actionable | Added a "Keep from v2" section. Input loss gets a persistent alert line. |
| Guide's "same text" conflicts with halving copy | Guide shows 1-2 sentences per section; the rest is behind disclosures. |

## v3 step 1b: Codex check of the fused stage chip
This followed the owner's single-chip refinement.

| Codex finding | Change |
|---|---|
| One source of truth | The chip replaces the state badge, the pipeline and the separate countdown numeral and lights. It is hidden at load and when idle. COMPLETE and ABORTED persist until dismissed. |
| ACTIVE should read **"Practising"** ("Go" is momentary; "Recording" implies storage; "Live" implies connectivity) | Adopted. |
| Proposed a green fill for Practising | Claude kept a **gold "now" fill** instead, so green still means only "on target" in live data. Codex had raised this same principle in round 2. |
| Keep "Round 3 of 8" **beside** the chip, not inside it | Adopted. |
| One persistent polite atomic status; announce each stage once; no per-second Rest chatter; screen readers get "Countdown, 3" | Adopted. |

## v3 build
Three builders worked in parallel:
- **T:** themes, shell, Train, Main and Guide.
- **D:** Device.
- **H:** History.

Each builder's cross-file requests (for example a boot crash from a removed sheet, page heads, `?theme=`, and
`.disclose`/`.setline`) were routed through Claude to T.

## v3 step 2: Codex screenshot review (crowding, word count, welcomeness)
**Verdict:** "V3 is substantially calmer and more welcoming: the word reductions translate into real breathing
room. Train, History and Main have clear focal groups; Device still makes calibration compete with source
selection, especially on mobile. Pace feels warmest, Slate crisp and Charcoal restrained."

| # | Codex fix | Applied |
|---|---|---|
| 1 | Bring calibration forward on Device | Source cards collapse to "Gamepad / wheel, 2 devices" plus **Change input**. At 390, Calibrate now starts about 600px down the page. |
| 2 | Stage status singular: the dock pill repeated "Active" | The dock pill reads only "Prototype". |
| 3 | No countdown look-alike LEDs | The chart LED strip is hidden whenever there is no live deviation, so only the chip shows lights during the countdown. |
| 4 | Reconnect instruction and chart | The empty alert row was dropped; the gap from Next to the readout is 40px at 1440 and 32px at 390. |
| 5 | Show "Simulated" once, including mobile | Device's per-section badges were removed. A compact "Simulated" label sits in the pre-release strip at 640px and below. |
| 6 | Shorten the Debrief | "Kept in this tab only" removed (the banner says it). Suggestion is now "Over 95% within tolerance across 8 scored rounds. Try Advanced." The confirm starts closed (`?confirm=1` opens it). |
| 7 | Identifiable disclosures | Each "Advanced" carries a visually-hidden channel ("Advanced brake settings"). The callout is renamed "How calibration works". |
| 8 | Provisional help access | 24px trigger, a hoverable tip, and Esc dismisses the tip before it can stop the session. |

**Final visible words** (view plus header), v2 to v3:

| View | v2 | v3 |
|---|---|---|
| Train | 511 | 173 |
| Device | 1065 | 189 |
| History | 1443 | 343 |
| Main | 356 | 176 |

**Final verification:**
- every shot in all three themes: no console errors, zero CSP violations (CSP enforced), no `[style]`, no overflow;
- live run: idle (chip hidden, big Start), then G, then the chip's lights 3/2/1 with "Get ready: hold the brake at 60%", then "Practising";
- learned keys still drive the session.
