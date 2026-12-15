# Trail Braking Trainer: five visual design options

These are design proposals only. No app source has changed. Each option is a static mockup under
`design/options/0N-<slug>/` with these files:
- `index.html`, `style.css` and `app.js` (the shared mockup runtime; `05` also has `theme.js`).
- Screenshots in `shots/`: `device-1440.png`, `train-1440.png`, `history-1440.png`, `train-390.png`.

Open `index.html#device`, `#train` or `#history` in a browser. Motion runs unless the OS asks for reduced
motion; screenshots were taken with reduced motion on, so they show the static snapshot.

## What all five share
- **Real content.** All five use the same labels and sample data, taken from `apps/web/src`. Every control in
  today's app has a home in every option, either visible or in an accordion, sheet or tab.
- **Train snapshot.** It shows the drill "Brake release into steering" (timed, B+S) with an ACTIVE session:
  - round 3 of 8, 2.4 s into a 5.0 s round, phase 2 of 3;
  - target brake 18%, you 21% (+3 pp), steering +22%.
- **Honesty rules hold on every view:**
  - the pre-release strip, with the full notice expandable;
  - MOCK is labelled;
  - GT7 steering shows "n/a" (never 0);
  - results are stated to live in this tab only;
  - presets are called proposed examples.
- **shadcn/ui component anatomy** replaces the default widgets:
  - Tabs for Mode;
  - a Toggle Group for B / S / T / B+S / S+T / B+S+T, where B+T is not offered;
  - Select popovers, Steppers, Sliders and Switches;
  - Badges for status;
  - Button variants;
  - an Accordion for diagnostics;
  - a Sheet for the drill editor;
  - a bindings Table with kbd chips;
  - an inline AlertDialog for "Apply to next session";
  - Sonner-style toasts.
- **CSP-clean.** Playwright checks every option: no `style=""` attributes, no `<style>` blocks, no external URLs, no console errors, and no page-level horizontal scroll at 390px. Live gauges use `<meter>`, SVG attributes and classes only.
- **Accessibility:** a skip link, one focusable h1 per view, labelled controls, a visible focus ring,
  `prefers-reduced-motion` support, and colour always paired with B/S/T letters and dash patterns.

### Build feasibility (applies to all five)
- **Stack.** Today: Vite + React 19 + TS, with CSP `style-src 'self'` and `font-src 'self'`. shadcn/ui means:
  - Tailwind v4 through `@tailwindcss/vite`: build-time CSS with no runtime, about 5-20 kB gz;
  - Radix primitives copied in through the shadcn CLI.
- **Shared new dependencies:**
  - `@radix-ui/react-{tabs,toggle-group,toggle,select,slider,switch,accordion,dialog,alert-dialog,tooltip,slot}`, about 2-8 kB gz each, 10-25 kB for the Select and Dialog stacks;
  - `class-variance-authority`, `clsx`, `tailwind-merge` and `lucide-react`;
  - `recharts` (about 90-160 kB gz) for the History charts, or plain SVG;
  - `tailwindcss` and `@tailwindcss/vite` as dev dependencies.
  - Origin UI is copied source, not a package. Prefer shadcn charts over `@tremor/react`, which still declares React 18 peer dependencies.
- **CSP and inline styles.**
  - Allowed: React `style={{}}` props on the client are CSSOM writes, which `style-src 'self'` permits. This covers Radix Slider, Switch and Accordion, Popper positioning and Recharts.
  - Blocked: `style=""` in prerendered HTML and any injected `<style>` tag.
  - Flagged pieces and workarounds:

    | Piece | Problem | Workaround |
    |---|---|---|
    | Radix Select and ScrollArea | inject a `<style>` block | move those rules into our CSS and patch, or use the Popover + Listbox pattern |
    | Radix Dialog / AlertDialog scroll lock (react-remove-scroll) | injects CSS | use the `<dialog>` element, or patch in a class-based lock |
    | shadcn `ChartStyle` | injects `<style>` per chart | replace with static `.chart-brake`, `.chart-steering` and `.chart-throttle` classes |
    | Sonner | injects its CSS at runtime | build our own small toast (an `aria-live` `<ol>`, as in the mockups) or patch Sonner |
    | Magic UI / Aceternity originals | built on `motion` (Border Beam, Number Ticker, Blur Fade); Motion `popLayout` injects styles | port each effect to CSS or anime.js (the mockups already do this in CSS) |
    | pixi.js (if ever used) | needs code generation | use the `pixi.js/unsafe-eval` adapter, which is CSP-safe |
    | three.js | the Draco and KTX2 loaders need blob workers and WASM | use procedural geometry only; no CSP relaxation |

- **60 Hz rule.**
  - Acquisition, session state and audio stay outside React and outside animation.
  - Nothing triggers a sound or a state change from an animation callback.
  - Decorative motion (beam, spotlight, ticker, blur text) is suspended while a round is ACTIVE and under reduced motion.
  - Only retrospective numbers are tweened, never the live pedal values.
  - Charts have tweening disabled and decimate long traces.

---

## 1. Paddock: `01-paddock/`
**Concept:** the reference site's clarity, re-cut as a dark instrument bench. It has:
- a wide centred container;
- a pill nav;
- per-channel calibration cards;
- one continuous session strip.

| Token | Value | Role |
|---|---|---|
| bg / surface / raised | `#121821` / `#1A2230` / `#232D3E` | page, panels, instruments |
| text / muted | `#E9EEF5` / `#A9B4C4` | body, secondary |
| brake / steering / throttle | `#FF7A7A` / `#7AB0FF` / `#5BD68A` | channel rails and badges (dark `#121821` labels on fills) |
| focus / banner | `#FFC83D` on `#3A2E0A` | focus ring, pre-release strip |
| Type | `system-ui` stack; `ui-monospace` value chips | no font download |
| Radius / spacing | 12 cards, 8 controls, 999 pills / 4-8-12-16-24-32 | |

Train layout (1440):
```
[logo  Trail Braking Trainer / tagline ][ (Main)(Device)(*Train*)(History)(Guide) ][badges: Gamepad  Audio  Core]
[Pre-release  Inputs and sounds are unverified. Results stay in this tab only...          Read the full notice]
+--------------------------------------------------------------------------------------+-------+
| * ACTIVE  | 3 of 8  ---==---- | 2.4 s of 5.0 s  [phase bar]  Phase 2 of 3            | STOP  |
|  (beam)   | [Start G][Pause Space][Resume][Complete round Enter][Skip round S]         | Esc   |
+--------------------------------------------------------------------------------------+-------+
 Next: 5 s rest, then countdown 3 2 1     Last command failed: ...            (toast) Round 3 started
+--------------- Live ------------------------------------------+ +---- Session setup ---------+
| [B 21% ==|--- target 18%] [S dial +22%] [T 0% not in drill]   | | [Freeform|*Guided*] tabs   |
| [B Target brake 18%, you 21% | +3 pp | in tolerance]          | | Drill  [Select v]          |
| [ target dashed vs actual solid trace, phase 1|2|3, playhead ]| | [preview svg]              |
| Enable session audio  [running]  Core ready v0.1.2  > Core    | | [Customize drill...] sheet |
+---------------------------------------------------------------+ | [Dual tone|Deviation]      |
                                                                  | (o) Fluctuation (o) Spoken |
                                                                  | Rounds [-8+] Rest [-5+] ...|
                                                                  +----------------------------+
```
- **Standout:**
  - Device has three calibration instrument cards (Brake, Steering, Throttle), each with:
    - a coloured rail and letter badge;
    - a big live value with endpoint ticks;
    - a steering-wheel dial;
    - mapping controls under the gauge.
  - An own-words "How calibration works" callout sits above them.
  - Wow element: a Border Beam runs around the session strip while ACTIVE.
- **Trade-offs:**
  - **Density:** medium.
  - **Accessibility:** strong (familiar patterns, 56-64px state).
  - **Build effort:** lowest. It is almost stock shadcn plus a dark theme.
  - **Eyes-free use:** good, since the strip puts state and Stop first.
  - **Risk:** the most conventional of the five, close to a generic dashboard if the cards spread.
- **Component map:**

  | UI part | Implementation | Approx. gz |
  |---|---|---|
  | Shell | shadcn NavigationMenu-style pill nav, Badge | |
  | Device | Card (calibration), Select, Stepper (Origin), Slider, Switch, Accordion (diagnostics), Table plus kbd | |
  | Train | Tabs, Toggle Group, Sheet (drill editor), Progress, custom SVG gauges and dial | |
  | History | shadcn charts (Recharts) | |
  | Border Beam | ported to CSS | 0 |
  | Number ticker on History metrics | anime.js v4 | 12-15 kB |
  | Gauge on-target to off-target colour ramp | d3-interpolate plus d3-color | 3-7 kB |

- **Codex verdict:**
  - Strengths: "Polished and recognizably motorsport-focused". ACTIVE and Stop dominate at both widths, the shadcn anatomy is convincing, and the honesty and CSP checks pass.
  - Fixes requested: control-boundary contrast, a complete steering phase editor, an honest suggestion, real data-table and metric-detail panels, readable chart text at 390px, and a proper driver-notes citation. All were applied (see COLLAB-LOG).

## 2. Pit Wall: `02-pit-wall/`
**Concept:** a full-bleed engineer console made of flat ruled panes, with no cards. It has:
- a left rail with full nav labels;
- a bottom status bar;
- a timing tower on Train that carries state, commands, Stop and per-round results.

| Token | Value | Role |
|---|---|---|
| bg / pane / pane-2 | `#0B1E2B` / `#10283A` / `#143247` | canvas, panes |
| text / muted | `#EEF5F9` / `#A6BFCF` | |
| control boundary / decorative rule | `#557C96` (3.4:1) / `#2B4C63` | essential borders vs dividers |
| attention / fault | `#FFD477` / `#FF929A` | selection, Pause; Stop and faults |
| brake / steering / throttle | `#FF8A80` / `#8FC2FF` / `#8BE28B` | channels |
| Type | Barlow Condensed for headings and numerals (self-host; falls back to Roboto Condensed / Arial Narrow); `system-ui` 15-16px body; `ui-monospace` tabular values | |
| Radius / spacing | 2 / 2-4-8-12-16 (dense) | |

Train layout (1440):
```
[logo Trail Braking Trainer  tagline ............................ Gamepad  unverified  Audio  Core]
[Pre-release  Pre-release build. Mock input is labelled MOCK; ... Full notice]
+--------+------------------------------------------------+------------------------+
| Main   | Train  Brake release into steering (timed, B+S)| * ACTIVE          R3/8 |
| Device |------------------------------------------------| 2.4 s of 5.0 s  ====-- |
|*Train* | Live input:  B bar 21% | S dial +22% | T 0%    | Phase 2 of 3           |
| History|              +3 pp in tolerance  target 18%    | Prepare|Countdown|Active|
| Guide  |------------------------------------------------| Last command failed... |
|        | Target vs actual (trace, phases, playhead)     | [Pause Space][Resume]  |
|        |------------------------------------------------| [Complete][Skip round] |
|        | Session setup: tabs, drill select, sheet,      | [ STOP SESSION   Esc ] |
|        | dual tone|deviation, switches, steppers | phase |  toast: Round 3 started|
| ACTIVE | Core (WASM) ready ...                          | Timing  R1 2.9 ok ...  |
+--------+------------------------------------------------+------------------------+
[Source Gamepad / wheel | 250 Hz | Audio running | Core ready ........ Version v0.1.2-11]
```
- **Standout:**
  - The timing tower: a readable-across-the-room state with round rows (MAE, within-tolerance, outcome) filling in like a race classification.
  - On Device, equipment rows plus an inspector.
  - On History, a round timing table that drives synchronised plots.
  - Wow element: number-ticker digit reels and a faint grid behind the trace.
- **Trade-offs:**
  - **Density:** highest; the most information per screen.
  - **Accessibility:** good once boundary contrast was fixed. Dense tables need care at 390px; the tower becomes a top band and timing rows collapse.
  - **Build effort:** medium. It needs ResizablePanel-like layout plus table-heavy work.
  - **Eyes-free use:** very good. State, Stop and the shortcut keys are always in one fixed column.
- **Component map:**

  | UI part | Implementation | Approx. gz |
  |---|---|---|
  | Shell | custom rail, plus shadcn Tabs at 900px and below | |
  | Panes | shadcn Table, Accordion inspectors, Select, Stepper, Switch, Slider | |
  | Drill editor | Sheet | |
  | Plots | SVG or Recharts (decimated) | 90-160 kB if Recharts |
  | Deviation colour | d3-interpolate | 3-7 kB |
  | Tower number ticker | CSS or anime.js | 0 / 12-15 kB |
  | Long-trace pan/zoom (optional) | pixi.js v8 plus pixi-viewport, only if SVG plus decimation is profiled as insufficient | 150-300 kB plus 8-20 kB |

  If pixi is used, it needs the `pixi.js/unsafe-eval` adapter, and the canvas needs the same table and keyboard controls as the SVG.
- **Codex verdict:**
  - Strengths: "Distinctive pit-wall layout, coherent component styling, dominant ACTIVE/Stop, no generic SaaS cliches."
  - Fixes requested: range and secondary-button contrast, focus clipping, collapsing timing rows on mobile, truncating long gamepad names in bindings, data-table and metric-detail panels, and an honest suggestion. Applied.

## 3. Cockpit: `03-cockpit/`
**Concept:** Train is a steering-wheel dash display:
- a shallow bezel;
- a 15-LED strip used as a deviation meter (centre = on target, always paired with signed "+3 pp" text and a position marker);
- a gear-style state block;
- chunky hardware command keys.

Device is a "Rig setup" with three tall channel columns. Setup lives in a "Pit menu" with tabs.

| Token | Value | Role |
|---|---|---|
| bg / bezel / screen | `#12110F` / `#1E1C19` / `#0A0C0B` | carbon, dash, display |
| text / muted / line | `#F4F1EA` / `#B9B2A6` / `#3A3733` | |
| LED green / amber / red | `#3DDC84` / `#FFB020` / `#FF5A52` | deviation LEDs, Pause, Stop |
| steering | `#5AB0FF` | steering instrument |
| Type | Bahnschrift / D-DIN (self-host D-DIN; falls back to Roboto Condensed / Arial Narrow); tabular numerals | |
| Radius / spacing | 18 bezel, 6 keys, 999 LEDs / 8-16-24 | |

Train layout (1440):
```
[.... Trail Braking Trainer / Eyes up. The release is in your ears.        Gamepad unverified Audio Core]
[ Main ][ Device ][*Train*][ History ][ Guide ]          <- MFD page keys
[Pre-release  Pre-release build: results stay in this tab only ...                        Full notice]
+===================================== dash bezel =====================================+
| B Deviation   o o o o o (o)(o)(o)(o)(o) o o o o o      Target 18%  You 21%            |
| +3 pp         under          v on target          over          [in tolerance]        |
| B Brake           |        ACTIVE           |  S Steering  (signed dial, -100..+100) |
| [tall bar] 21%    |   R3/8   2.4 s of 5.0 s |        +22%  target +23%               |
| notch=target 18%  | Phase 2 of 3: release...|  T Throttle 0%  not in this drill      |
| ---------------- target vs actual (brake + steering), playhead ---------------------- |
| [Start G] [PAUSE Space] [Resume] [Complete round Enter] [Skip round S] [STOP Esc]     |
+=======================================================================================+
 Last command failed ...   Results are ready: open History.        (toast) Round 3 started
+------------- Pit menu: [Drill][Audio][Session][Core] -----------------------------------+
| Mode [Freeform|*Guided*]  Drill [Select v]  [Customize drill parameters]  [preview]   |
+---------------------------------------------------------------------------------------+
```
- **Standout:**
  - The LED deviation strip and gear-style state: the most "in the car" feel, readable at a glance from the rig.
  - Wow element: a single Spotlight sweep across the bezel on load.
- **Trade-offs:**
  - **Density:** medium.
  - **Accessibility:** LEDs must stay supplementary (they are, with signed text); amber and green alone don't separate states. Codex flagged the "motorsport cosplay" risk, so the bezel stays shallow with no glow, textures or chasing lights.
  - **Build effort:** medium-high (custom SVG instruments and key styling).
  - **Eyes-free use:** very good on a monitor beside the rig. At 390px the state and keys sit in the first screen.
- **Component map:**

  | UI part | Implementation | Approx. gz |
  |---|---|---|
  | Command keys | shadcn Button variants (xl) | |
  | Pit menu | Tabs | |
  | Controls | Toggle Group, Select, Slider, Switch, Stepper | |
  | Drill editor | Sheet with per-phase Accordion rows | |
  | Diagnostics | Accordion | |
  | LED strip, dial, bars | custom SVG | |
  | LED countdown stagger and round transitions | anime.js v4 | 12-15 kB |
  | Spotlight | ported to CSS | 0 |
  | Optional hero on Device: lazy 3D pedal box + wheel | `three` + `@react-three/fiber`, procedural geometry, no loaders, no postprocessing; SVG fallback; off under reduced motion and while ACTIVE | 150-200 kB + 40-60 kB, lazy |

- **Codex verdict:**
  - Strengths: "Strong visual direction: bezel, instrument typography and chunky keys feel distinctive."
  - Fixes requested: group state, round, Pause and Stop; slider and option-focus contrast; an honest suggestion; a real per-phase editor; the History column clipping; and sizing the gear text so SOURCE_LOST fits. Applied.

## 4. Pace Notes: `04-pace-notes/`
**Concept:** an audio-first focus mode framed as a rally roadbook. Train leads with one giant instruction that
mirrors the spoken cue ("Release while steering in"), with state, round and Stop on the same block. The next
note is subordinate. A tulip box holds the target-vs-actual trace and a waveform strip. Setup sits in compact
numbered "stations" (accordion), and the nav is numbered stages.

| Token | Value | Role |
|---|---|---|
| bg / section / line | `#10221D` / `#183129` / `#2E4A40` | |
| control boundary | `#6E8F82` | essential borders (3:1) |
| text / muted | `#F2F5E8` / `#B9C7B8` | |
| note yellow / interruption / focus | `#F3D76B` (dark `#10221D` labels) / `#FFAAA0` / `#9DCFF5` | active note, Stop and faults, focus and compare |
| brake / steering / throttle | `#FF9C8F` / `#9DCFF5` / `#A6E3A1` | |
| Type | Atkinson Hyperlegible (self-host, a legibility-first humanist face; falls back to Trebuchet MS / Segoe UI); `ui-monospace` timings; hero `clamp(2.5rem, 7vw, 6rem)` | |
| Radius / spacing | 6 / 8-16-24-40 | |

Train layout (1440):
```
[logo Trail Braking Trainer  [1 Main][2 Device][*3 Train*][4 History][5 Guide]   Gamepad  Audio  Core]
[Pre-release  Mock input is labelled MOCK, hardware is unverified, and results stay in this tab only.]
03  Train   Brake release into steering, guided, intermediate
R3 |#[ACTIVE]  Round 3 of 8   2.4 s of 5.0 s                       [Pause Space] [ STOP Esc ]|
   |#Prepare -- Countdown 3 2 1 -- (Active) -- Rest 5 s next                               |
   |#Phase 2 of 3   1.5 s to 3.5 s                                                         |
   |#  Release while                                                                       |
   |#  steering in                          <- giant, mirrors the spoken cue               |
   |#[Next] hold steering +50% at 3.5 s                                                    |
2.4s [ tulip box: target vs actual trace, playhead ][ Inputs: B 21% | S dial +22% | T 0% ]
     [ waveform: your brake so far (solid) | target still to come (outline) ]
Keys [Start G][Pause Space][Resume][Complete round Enter][Skip round S][STOP Esc]   (toast)
Setup 3.1 Drill v (tabs, toggle group, select, preview, Customize...)  3.2 Audio >  3.3 Rounds >  3.4 Core >
```
- **Standout:**
  - The giant instruction: the screen says what the ear hears. It is the clearest expression of "audio-first" and works from across the room.
  - Wow element: a blur-fade word reveal on each instruction change, plus the audiowaveform-style mirrored trace.
- **Trade-offs:**
  - **Density:** low to medium on purpose; stations keep it compact.
  - **Accessibility:** best of the five (big type, hyperlegible face, plain language).
  - **Build effort:** medium. It needs a mapping from drill phases to instruction text: a small new copy table, no new logic in the Go core.
  - **Eyes-free use:** best.
  - **Risk:** experts may want more numbers on screen. History is less dense than Pit Wall.
- **Component map:**

  | UI part | Implementation | Approx. gz |
  |---|---|---|
  | Stations | Accordion | |
  | Setup controls | Tabs, Toggle Group, Select, Stepper (Origin), Switch, Slider | |
  | Drill editor | Sheet | |
  | Recommendation confirm | AlertDialog-style inline confirm | |
  | Trace and waveform | SVG | |
  | Instruction change and 3-2-1 countdown | anime.js v4 timeline, driven by session time, never driving it | 12-15 kB |
  | Blur fade | ported to CSS | 0 |
  | Waveform look | Tone.js / audiowaveform as visual inspiration only; no audio dependency | 0 |

- **Codex verdict:**
  - Strengths: "Strong direction: roadbook hierarchy feels distinctive, the instruction dominates, custom controls largely match shadcn anatomy."
  - Fixes requested:
    - a bigger Stop;
    - consistent metrics and suggestion;
    - boundary and focus fixes;
    - a compact deviation chip at 390px;
    - future waveform bars drawn from the target, not as "your brake".

    Applied; the snapshot was also harmonised to 18% / 21%.

## 5. Timing Sheet: `05-timing-sheet/`
**Concept:** an official timing sheet / setup sheet. It has:
- a masthead with a session-sheet number and index tabs;
- ruled tables, numbered sections and margin notes;
- serif headings only.

Train has a ruled session strip, then "Run sheet" and "Live" columns. History is a classification report.
Dark "night sheet" is the default; a light paper theme is one Switch away.

| Token | Value | Role |
|---|---|---|
| bg / sheet | `#1C1F22` / `#24282C` (light: `#F3F4F1` / `#FFFFFF`) | |
| ink / muted | `#EEEDE8` / `#B0B4B8` (light: `#15191E` / `#50565E`) | |
| essential rule / decorative rule | `#7A838D` (3.9:1) / `#4A5057` | borders vs dividers |
| red pen / blue ink / green | `#FF8A80` / `#9FCBFA` / `#AAD4B0` (light: `#B3261E` / `#1D4E89` / `#2E6B3A`) | Stop and brake / steering and notes / ready |
| focus | `#FFD166` (light `#1D4E89`) | |
| Type | Charter / Iowan Old Style / Georgia for headings only; `system-ui` body; `ui-monospace` tabular data | |
| Radius / spacing | 0-2; 1px rules, 2px double at section breaks / 4-8-16-24 | |

Train layout (1440):
```
Trail Braking Trainer            [Session sheet No. 0412 | Source Gamepad unverified | Audio | Core | Paper theme (o)]
Brake release, trained by ear.
[1 Main][2 Device][*3 Train*][4 History][5 Guide]
[Pre-release] Mock input is labelled MOCK. Hardware and speech are unverified, ... this tab only.   Full notice
[3] Train ======================================================= Brake release into steering, guided
+---------------------+-------------------+---------------------------------------------+
| State               | Round             | Elapsed                                     |
| [[ ACTIVE ]]        | 3 of 8            | 2.4 s of 5.0 s  [==========|----]           |
| Countdown done|Active| 2 done. Primary: brake | Phase 2 of 3: release while steering in |
|---------------------------------------------------------------------------------------|
| [Start G] [Pause Space] [Resume] [Complete round Enter] [Skip round S] [  STOP  Esc ] |
| Last command failed: ...                              | Round 3 started (toast)        |
+---------------------------------------------------------------------------------------+
Run sheet ---------------------------      Live -----------------------------------------
3.1 Drill   [Freeform|*Guided*]            B Brake    [ruled meter |notch 18]     21%
    Drill   [Select v]                     S Steering (signed dial)              +22%
    Targets [graph-paper preview]          T Throttle [ruled meter]               0%
    Guided audio [Dual tone|Deviation]     [B] Target brake 18%, you 21%, +3 pp  [in tolerance]
3.2 Rounds  [-8+] [-5+] [-3+]              [ trace on graph paper, phases, playhead ]
3.3 Session audio  3.4 Core (WASM)
```
- **Standout:**
  - History as a classification report: rounds ranked by MAE, with NC rows for the source-lost and low-coverage attempts, aligned plots, metric tables with margin notes, and trend rows.
  - Wow element: a data-aligned graph-paper grid behind every chart (static, so it costs nothing under reduced motion).
- **Trade-offs:**
  - **Density:** high on History, medium elsewhere.
  - **Accessibility:** strong. It has a light theme (the only option that ships one) and table semantics everywhere.
  - **Build effort:** medium (lots of tables, two themes).
  - **Eyes-free use:** good. The session strip is big, but the sheet metaphor is the least "glanceable".
  - **Risk:** it can read as a report tool rather than a trainer.
- **Component map:**

  | UI part | Implementation | Approx. gz |
  |---|---|---|
  | Layout | shadcn Table-heavy, Tabs as index tabs | |
  | Controls | Select, Stepper, Toggle Group, Switch (theme), Slider | |
  | Diagnostics | Accordion | |
  | Drill editor | Sheet | |
  | Charts | Recharts or SVG with a graph-paper pattern | 90-160 kB if Recharts |
  | Staggered classification-row reveal on History | anime.js v4 | 12-15 kB |
  | d3-interpolate | optional (Codex: probably unnecessary) | |
  | Hero | none | |

- **Codex verdict:**
  - Strengths: "Serif headings, ruled forms and graph-paper charts give a distinctive, coherent identity without generic AI styling."
  - Fixes requested: put Stop beside the state at 390px, make the snapshot agree with the drill, rule and focus contrast, a real phase editor, a tighter Device top section, and scrollable charts on mobile. Applied.

---

## Comparison matrix
Scores are 1-5; higher is better. For build effort, 5 means least effort.

| | 1 Paddock | 2 Pit Wall | 3 Cockpit | 4 Pace Notes | 5 Timing Sheet |
|---|---|---|---|---|---|
| Distinct from today / from generic | 3 | 5 | 5 | 4 | 4 |
| Fit to "audio-first, eyes elsewhere" | 3 | 4 | 4 | 5 | 3 |
| Device (calibration) clarity | 5 | 4 | 4 | 4 | 4 |
| History (analysis) depth | 3 | 5 | 3 | 3 | 5 |
| Density at 1440 | 3 | 5 | 3 | 2 | 4 |
| 390px behaviour | 4 | 3 | 4 | 4 | 4 |
| Accessibility headroom | 4 | 3 | 3 | 5 | 4 |
| Build effort (5 = least) | 5 | 3 | 2 | 4 | 3 |
| Closest to the owner's reference | 5 | 2 | 2 | 2 | 2 |
| Heavy hero (optional) | none | pixi (only if profiled) | three.js on Device | none | none |

## Recommendation
**Pit Wall (2), with Pace Notes' instruction block adopted as Train's hero.**

Why Pit Wall as the base:
- It fixes all three owner complaints most decisively: width, density and widgets.
- It keeps state, faults, keys and Stop in one fixed column that never scrolls away.
- History becomes a real analysis tool.

What Pace Notes adds:
- Its giant spoken-cue instruction ("Release while steering in") is the single best idea for an audio-first trainer.
- It drops into the top of Pit Wall's tower or Train pane with no layout conflict.

Fallbacks:
- If the owner wants to stay close to the trailbraking.uk feel, **Paddock** is the low-risk, fastest-to-build choice. Its Device calibration cards are the best of the five and could be reused in any option.
- Cockpit is the most striking, but it costs the most to build and carries the most stylistic risk.
- Timing Sheet is the strongest choice if review and History matter more than live training.
