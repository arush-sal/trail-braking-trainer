# Cockpit v3: design spec (build from this)

**What this is.** A design proposal. The prototype in this folder is the visual and behavioural reference, not app
code. Every live value in it is simulated, and the UI says so: a "Simulated" chip in the header (a compact label at
390px), MOCK badges, and "Sample data" in History. v2 is kept unchanged in `../cockpit-v2/` for comparison.

**How to run it.** Serve the folder over http, for example `http://127.0.0.1:5181/cockpit-v3/`. The bottom-right
**Prototype** dock (inside the Menu sheet on phones) holds:
- **Theme:** Pace, Slate or Charcoal.
- **Train states:** Idle, Countdown, Active, Paused, Rest, Complete, Source lost, Overlap, Stopped.
- **Sound locked.**

**URL parameters** for review:

```
?theme=pace|slate|charcoal&state=...&t=2.4&freeze=1&reduce=1&confirm=1
```

**Shots** (in `shots/`):
- `train-active-1440-<theme>`, `train-countdown-1440-<theme>` and `device-1440-<theme>` for all three themes;
- `train-390-pace`, `device-390-pace`;
- `history-1440-pace`, `main-1440-pace`, `train-idle-1440-pace`, `train-rest-1440-pace`.

## 1. Decision record
| Round | Decision |
|---|---|
| v1 | The owner picked **Cockpit** (option 3 of 5) for its dash language. |
| v2 | Built on **Pace Notes' Train structure** (big chart with axes, Next cue, Inputs beside the chart, numbered setup) with Cockpit accents. Alcantara palette. |
| v3 | The owner found v2 **too cramped and wordy**, rejected Alcantara, and didn't want the rig. |

v3 rules:
1. **Breathing room.** Larger gaps (32-48px between groups), fewer and larger elements, less panel chrome. No
   above-the-fold budget: during an active round, only the instruction, the chart and Pause/Stop must be visible
   at 1440x900.
2. **Half the words.** Labels instead of sentences, each status once per screen, and progressive disclosure one level
   deep (never a disclosure inside a disclosure). Measured visible words (view plus header), v2 to v3:

   | View | v2 | v3 |
   |---|---|---|
   | Train | 511 | 173 |
   | Device | 1065 | 189 |
   | History | 1443 | 343 |
   | Main | 356 | 176 |

   These are final counts, taken after the Codex review fixes.
3. **One focal point per screen:**
   - Train: the instruction plus the chart.
   - Device: the calibration cards.
   - History: the selected round's chart.
   - Main: the headline plus the live mini-dash.
4. **Rig visual removed**, so three.js is gone from the prototype and from the build.
5. **Stage indicator:** a single **fused stage chip**, hidden when idle. It shows only the current stage and replaces the old state badge, stage pipeline and countdown numeral. See section 4.

## 2. Tokens (`css/tokens.css`)

### Themes
Three CSS custom-property themes on `<html data-theme>`; `pace` is the default (`:root`). Switch live from the dock
or with `?theme=`.

| Token | pace (default) | slate | charcoal | Role |
|---|---|---|---|---|
| `--bg` | `#10221D` | `#11171F` | `#151515` | page, and `--on-fill` text |
| `--surface` | `#162C26` | `#18202A` | `#1D1D1C` | quiet panels |
| `--raised` | `#1E372F` | `#202A36` | `#262624` | gauges, keycaps, inputs |
| `--sunken` | `#0B1915` | `#0C1117` | `#101010` | chart plot |
| `--divider` | `#2B463C` | `#2D3947` | `#363532` | decorative separators, unlit LEDs |
| `--line` | `#6E8F82` | `#6F8297` | `#7F7B74` | essential boundaries, >= 3.6:1 |
| `--edge` | `#88A79A` | `#899BB0` | `#99948C` | strong outlines, >= 4.9:1 |
| `--text` | `#F2F5E8` | `#EEF2F6` | `#F1EEE7` | tinted cream, >= 11.6:1 |
| `--muted` | `#B9C7B8` | `#B3BECB` | `#BEB9B0` | secondary, >= 7.3:1 |
| `--signal` | `#F3D76B` yellow note | `#F4C66E` amber | `#F2B872` apricot | the single "now" accent: instruction verb phrase, Practising chip, primary action, focus ring |
| `--brake` | `#FF9F92` | `#F69D91` | `#F39B8F` | coral, always with a **B** badge |
| `--steer` | `#9FC4F5` | `#A3C5F7` | `#A7C2F2` | blue, always with an **S** badge |
| `--throttle` | `#7FDCD2` | `#76D8CD` | `#78D5CA` | teal, always with a **T** badge |
| `--led-r` / `--led-a` | `#F47C6E` / `#F0B85A` | same | same | fault and Stop / warn and paused |
| `--led-g` | `#9BE08F` | `#93DB8E` | `#96DB8E` | on target, complete |

**Derived tokens:**
- `--*-tint`: the base colour at 14-16% alpha, used for badge fills.
- `--hover`: `color-mix(in srgb, var(--raised) 90%, var(--text))`.
- `--shade`: `#040706`, the shadow base.
- `--focus-ring`: `var(--signal)`.

**Contrast** (computed in all three themes):
- text >= 4.5:1 on bg, surface and raised;
- essential lines >= 3.6:1;
- `--on-fill` on every fill >= 4.5:1;
- focus and alert pairs >= 6.3:1.

**Colour rules:**
- Every colour in CSS and JS is a token or a `color-mix()` of tokens. There are no hex literals outside `tokens.css`.
- SVG colours come from classes (`.c-b`, `.c-s`, `.c-t`, `.c-target`, `.c-actual`), never from hex attributes.
- Green means only "on target" or "complete" in live data. The Practising chip is gold, meaning "now".
- Colour is never the only signal: B/S/T badges, dashed for target and solid for actual, and signed "+3 pp" text next to the LEDs.

### Type
Atkinson Hyperlegible (400, 400 italic, 700) for UI and the instruction. Barlow Condensed (500, 600, 700) for
numerals. Both are self-hosted woff2 (OFL). Numbers use `tabular-nums`.

| Token | Size | Use |
|---|---|---|
| `--fs-instruction` | `clamp(36px, 3vw + 12px, 64px)` | the instruction (Atkinson 700; verb phrase in `--signal`); about 30px at 390 |
| `--fs-value` | 44 | input values (Barlow 600); calibration gauges 64 |
| deviation readout | 40-48 | "+3 pp" (Barlow) |
| `--fs-panel` | 22 | section titles |
| `--fs-next` | 18 | Next line (muted) |
| `--fs-body` | 16 | body |
| `--fs-label` | 14 | labels, buttons |
| `--fs-tick` | 12 | chart ticks (rendered size never below 12) |

### Spacing, radius, elevation, layout
| Token | Values |
|---|---|
| Spacing | `--s1`..`--s10` = 4 / 8 / 12 / 16 / 20 / 24 / 32 / 40 / 48 / 64 |
| Groups | 32-48 apart (`--s7` / `--s9`); rows directly in a view are 48 apart |
| Panel padding | `--pad-panel` 28 |
| Radius | `--r-chip` 6, `--r-control` 10, `--r-panel` 16, `--r-pill` 999 |
| Elevation | panels are flat `--surface` with no border; keycaps are e2 (`--edge` border, 3px bottom, `--e2-shadow`); overlays use `--overlay-shadow` plus 1px `--line` |
| Layout | `--content-max` 1200; `--page-pad` 48 / 24 (<= 900) / 16 (<= 600); header 64; breakpoints 900 and 600 |

## 3. Component inventory
**Target stack:** Vite + React 19 + TS + Tailwind v4 (build-time) + shadcn (Radix copied in).

**CSP:** `default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'`.
- The prototype **enforces** this policy with a meta tag, and every view runs with zero violations.
- React `style={{}}` on the client is a CSSOM write, which is allowed. Markup `style=""`, injected `<style>` and inline scripts are not.

| UI part | Implementation | Notes and CSP |
|---|---|---|
| Fused stage chip | custom `StageChip` (`span.stage[data-stage]`: icon + text; the countdown variant adds 3x5 LEDs + numeral) | state from the session clock only |
| Instruction, Next | plain text components | |
| Pause / Stop (hero), Start (idle) | `Button` variant `keycap` size `lg` (76px) | `aria-disabled` keeps disabled keys focusable |
| More menu (Start, Resume, Complete round, Skip round, with key chips) | native `popover` menu, or shadcn `DropdownMenu` | DropdownMenu (Radix) uses Popper style props, which are CSSOM-safe. The prototype's native popover isn't an ARIA menu; implement roving arrow keys in the build. |
| Chart (two lanes, phases, tolerance band, target/actual, riding labels "B 18 / 21", playhead label "2.4 s") | custom SVG (`createChart`) | per-frame attribute writes, no tweening; **not Recharts** for live data |
| Deviation readout + LED strip (15, `aria-hidden`) | custom | strip hidden when there is no live deviation |
| Chart details (waveform, legend, values table) | shadcn `Collapsible` / native `details.disclose` | one level |
| Inputs (badge, gauge, value; drill channels only) | custom SVG gauges and dial | gauges fill via CSSOM custom properties |
| Toasts | **our own** toaster (`ol[aria-live=polite]`, max 3, 5 s) | Sonner injects CSS at runtime, so don't use it unpatched |
| Setup line + **Change session** | `setline` (summary + outline Button) + shadcn `Sheet` | Radix scroll-lock injects CSS: use a class lock or `<dialog>` |
| Session sheet: Drill / Sound / Rounds, then More options | `Select` (Radix Select injects `<style>`: patch it out or use Popover + Listbox), `Tabs`, `ToggleGroup`, Origin UI stepper, `Switch`, `Collapsible` | |
| Device stepper (1 Pick input, 2 Calibrate, 3 Check sound) | an `ol` of anchor links, `aria-current="step"` on the section in view; a check only when the step is done | |
| Source cards and the selected-source summary with **Change input** | `RadioGroup` styled as cards + `Collapsible` "Details" | |
| Calibration cards | custom gauge + `Button` + `Switch` (Invert) + `Collapsible` "Advanced" (device `Select`, kind `Select`, index stepper, deadzone `Slider`) | Radix Slider thumb positioning is CSSOM, so allowed |
| Keys / Voice / Speech rows | `setline` + `Sheet` (learn grid; voice privacy acknowledgement + Enable; speech toggles, rate, voice) | |
| Diagnostics | a quiet link opening a `Sheet` with an `Accordion` | |
| History round list | `ToggleGroup`/listbox of rows (round, outcome dot, MAE) | |
| Metric tiles | `dl.metric` | |
| More detail (metrics table, compare, trends) | `Collapsible` + `Table` | tables scroll inside labelled focusable regions on phones |
| Suggestion | Card + inline `AlertDialog`-style confirm; **closed by default** (`?confirm=1` opens it for review) | |
| Theme switcher (prototype only) | `ToggleGroup` in the dock | ships as a user setting only if the owner wants it |
| Motion | anime.js v5 (12-15 kB gz with the modules used) on plain objects written to CSSOM | no `<style>` or `eval` (scanned) |

**New npm dependencies:**
- Radix primitives (tabs, toggle-group, select, slider, switch, collapsible, accordion, dialog, alert-dialog, dropdown-menu, tooltip, slot);
- `class-variance-authority`, `clsx`, `tailwind-merge`, `lucide-react`;
- `animejs`;
- dev: `tailwindcss`, `@tailwindcss/vite`.

**No `three`.** Fonts are about 115 kB woff2 in total.

## 4. Fused stage chip and motion
The chip is hidden at page load and in IDLE. It is the single source of truth for the stage; "Round 3 of 8" sits
beside it. One persistent polite atomic `role=status` announces each stage change **once**:
- countdown ticks update without queuing;
- Rest does not announce every second;
- toasts do not repeat the announcement;
- source loss is also a persistent alert line under the hero.

| State | Chip | Motion (anime.js) | Reduced motion |
|---|---|---|---|
| PREPARE | outlined `--signal`, "Get ready" | 150 ms fade | instant |
| COUNTDOWN | the chip **is** the light sequence: 15 red LEDs in 3 groups of 5 that light at 3, 2 and 1, plus a numeral. Screen readers get "Countdown, 3". The instruction reads "Get ready: hold the brake at 60%". | each group and the numeral pop (opacity plus scale 1.12 -> 1, 280 ms `outExpo`); at 0, all lights out (the chip dims for 120 ms) | lights and numeral swap instantly each second; timing kept |
| ACTIVE | `--signal` fill, dark text, "Practising" | 150 ms cross-fade from the previous label | instant |
| REST | outlined `--signal`, "Rest 4 s" (counts down) | a 3-number debrief (MAE, in tolerance, start delay) rises 16 px, 320 ms `outQuart`, 60 ms stagger; no tickers | end state |
| PAUSED | `--led-a`, pause icon, "Paused" | static, no pulse; live values freeze | same |
| SOURCE_LOST | `--led-r`, warning icon, "Input lost", plus the alert "No input for 250 ms. Check the connection." | static; values read **n/a**, the trace breaks | same |
| COMPLETE | `--led-g`, check icon, "Session complete" (until dismissed) | 150 ms fade | instant |
| ABORTED | `--led-a` outline, stop icon, "Stopped" | 150 ms fade | instant |

**Other motion:**
- **Live values:** a rAF loop with **no tweening**, paused when the tab is hidden or the view is inactive. The deviation readout and LED strip update per frame; the polite live summary updates at most every 2 s.
- **Overlap:** steady red on the 3 outer LEDs at each end, plus the text "Overlap: brake and throttle both pressed", and the throttle row appears. No flashing (WCAG 2.3.1).
- **History entry:** an 8 px rise, 240 ms, 40 ms stagger, once.
- **Theme switch:** instant.
- **State-driven animation:** the session clock decides state; animation never gates state, and audio is never triggered from an animation callback.

## 5. Layouts

### Train
**1440, active round:**

```
[logo Trail Braking Trainer     Main  Device  Train  History  Guide      (Gamepad / wheel unverified) (Simulated)]
[Pre-release: results stay in this tab only.  Full note]

  (Practising)  Round 3 of 8                                       [ Pause  Space ] [ Stop  Esc ]  More v
  Release while steering in                                        <- focal, 64px
  Next: hold steering +50% at 3.5 s
                                                                   (32-48px)
  +3 pp  in tolerance                 o o o o o o ooooo o o o       INPUTS
  Brake %   100 | phase 1 hold | phase 2 release + steer | phase 3  |  B  [pedal]   21%
            0   ----dashed target / solid actual--- [B 18 / 21]     |
  Steering % (provisional) +50/0/-50       [S +22 / +22]            |  S  (dial)   +22%
            0 ............ [2.4 s] ............................ 5 s
  Chart details v
  Brake release into steering: 8 rounds, dual tone                   [Change session]
```

- **Idle:** the chip is hidden. A large **Start (G)** stands where Pause and Stop are, and the instruction reads "Press Start when you're ready".
- **Countdown:** the chip is the light sequence, the instruction reads "Get ready: hold the brake at 60%", and the chart's LED strip is hidden.
- **Feedback:** one toaster at the bottom right. "Last command failed" appears only on a real rejection, as a toast plus a 6 s note under Pause and Stop.
- **Esc:** closes an open sheet, popover or tooltip first; only then does it stop the session. Shortcuts are suppressed while a dialog or popover is open, except P (Change session).

| Width | Layout |
|---|---|
| 768 | Inputs sit under the chart in a row; hero buttons below the instruction |
| 390 | chip + round, instruction ~30px, Next, chart (labels >= 12px), inputs; a sticky bottom bar with Pause / More / Stop (48px, safe-area inset); a compact "Simulated" label stays visible |

### Device: "Set up your rig"
```
  Set up your rig
  (1) Pick input  -- (2) Calibrate -- (3) Check sound            <- sticky slim stepper

  1 Pick input:  Gamepad / wheel, 2 devices                      [Change input]   Details v
  2 Calibrate                                    How calibration works v
    +-- B Brake ---------+  +-- S Steering ------+  +-- T Throttle -------+
    | [gauge]       46%  |  | (dial)       +22%  |  | [gauge]         0%  |   <- visual anchor
    | [range bar]        |  | [range bar]        |  | [range bar]         |
    | Press fully, then  |  | Turn lock to lock. |  | Press fully, then   |
    | release.           |  |                    |  | release.            |
    | [Calibrate range]  |  | [Calibrate range]  |  | [Calibrate range]   |
    | [Detect]           |  | [Detect][Set center]| | [Detect]            |
    | (o) Invert         |  | ( ) Invert         |  | (o) Invert          |
    | Advanced v         |  | Advanced v         |  | Advanced v          |
    +--------------------+  +--------------------+  +---------------------+
  3 Check sound  [Enable sound] [Test tone]  Volume ----o--   More options v

  Keys    G start, Space pause/resume, Enter complete, S skip, Esc stop.     [Customize keys]
  Voice   Voice commands off.                                                [Set up voice]
  Speech  Spoken instructions, countdown and summaries on.                    [Change speech]
  Diagnostics   Hardware is unverified until recorded in docs/validation-log.md.
```

- **Sections, not a wizard:** every control stays reachable.
- **Pick input:** the source cards collapse into the selected-source summary; **Change input** brings them back.
- **Calibrate range:** shows capture progress on the range bar and offers Stop and Cancel.
- **Learned keys** are wired into the session.
- **Diagnostics** opens a sheet with the full accordion: raw axes and buttons, normalized values, polling, visibility, events, capabilities, copy report.

| Width | Layout |
|---|---|
| 768 | cards 2-up, then 1-up |
| 390 | one column, 44px targets; the stepper stays one line |

### History: "Debrief"
- **Head:** "Review only, not needed while driving." with the session line "Brake release into steering. 9 attempts, 8 scored. Sample data."
- **Focal area:** the round list (round, outcome dot, MAE) beside the R3.1 chart, plus a quiet zoom row (`- + left right 0`, which also works as keys when the chart is focused) and "Chart tools" (filtered trace, data table).
- **Four metric tiles:** MAE brake, within tolerance (with steering below), start delay, end delay.
- **One Suggestion card:** "Over 95% within tolerance across 8 scored rounds. Try Advanced." with **Apply to next session** and an inline confirm. The prototype says Train does not change.
- **More detail:** all metrics with the details switch (one N/A, one low-coverage mark), compare rounds, trends.

| Width | Layout |
|---|---|
| 390 | the round list becomes a 3x3 chip grid so the chart stays near the top |

### Main and Guide
- **Main:** the headline "Brake release, trained by ear.", one sentence, **Open Train**, and the live mini-dash (Pause animation control, labelled simulated). Then 3 one-line Quick start steps and 3 short "What you train" cards.
- **Guide:** a reading width of 68ch, one or two visible sentences per section, the rest behind disclosures, and "General guidance only, not coaching advice."

## 6. Accessibility
- **Contrast:** AA in all three themes, including focus. Gold or danger fills get a dark inset ring plus an outer gold ring.
- **Focus and keyboard:**
  - a visible focus ring, a skip link, and one `h1` per view;
  - sheets: named, focus moves in, contained, Close, focus returns to the opener;
  - disclosures are native `details` and summaries are distinguishable, e.g. "Advanced" carries visually-hidden channel context;
  - tooltips (provisional steering) are reachable by keyboard, can be hovered and dismiss with Esc, with a 24px+ trigger.
- **Live regions:** one status for stage changes and one for the 2 s value summary. Source loss is an alert, once. No per-frame announcements.
- **Charts:** `role=img` with a text summary plus the values table under Chart details. LEDs are `aria-hidden`.
- **Motion:** `prefers-reduced-motion` and `?reduce=1` are honoured; no flashing; Main's autoplay has Pause.
- **Honesty:**
  - the pre-release line is on every view;
  - Simulated and MOCK are labelled;
  - n/a, never 0;
  - GT7 steering n/a;
  - results stay in this tab only;
  - presets are proposed examples;
  - hardware is unverified until recorded in `docs/validation-log.md`.
- **Touch:** targets of at least 44px at <= 640px; the sticky bar is 48px.

## 7. Prototype file map
| Path | Contents |
|---|---|
| `index.html` | all views; Device between `<!-- DEVICE:BEGIN/END -->`, History in its marker region |
| `css/tokens.css` | themes and tokens |
| `css/components.css` | `.disclose`, `.setline`, `.stage`, `.metric`, `.menu`, sheet, toast, keycap, badge, `.leds` |
| `css/app.css`, `css/device.css`, `css/history.css` | view styles |
| `js/main.js`, `router.js`, `ui.js`, `session.js`, `sim.js`, `dash.js`, `motion.js`, `keys.js` | as in v2 |
| `js/dock.js` | theme switcher and states |
| `js/device.js`, `js/history.js` | view logic |
| `fonts/`, `vendor/anime.esm.min.js` | anime.js v5.0.1; no three.js |
