import type { Role } from "../auth";

/* ------------------------------------------------------------------------------------------
 * The 90-second demo, as data. Each step opens a route as a role, then plays timed beats: a
 * spotlight on one element, an optional action, an optional caption change. Speaker notes are
 * for the presenter (press N). Durations add up to exactly 90 seconds (script.test.ts).
 * ---------------------------------------------------------------------------------------- */

export type DemoAction =
  | "replay-theater" // let the Decision Theater play again (it plays once per session)
  | "move-whatif" // move the what-if slider: the "you" dot moves on the people map
  | "verify-passport" // press "Check this code" on the passport
  | "open-override" // open the override with a reason (never submitted in the demo)
  | "close-override"
  | "replay-rule" // the fairness lab replays the frozen flag rule
  | "simulate"; // start the simulator for this step if the server allows writes

export interface Beat {
  /** ms from the start of the step. */
  at: number;
  /** CSS selector to put the spotlight on (scrolled into view). */
  spotlight?: string;
  action?: DemoAction;
  caption?: string;
}

export interface DemoStep {
  id: string;
  title: string;
  /** Where the step plays; `null` role means signed out. */
  route: string;
  role: Role | null;
  /** What the audience reads. */
  caption: string;
  /** What the presenter says (press N). */
  notes: string;
  /** ms. */
  duration: number;
  beats: Beat[];
}

/** The what-if beat moves this slider to this fraction of its range (the recorder mirrors it). */
export const WHATIF_MOVE = { feature: "transaction_frequency", fraction: 0.3 } as const;

export const DEMO_SCRIPT: DemoStep[] = [
  {
    id: "landing",
    title: "The promise",
    route: "/",
    role: null,
    caption: "Credit decisions you can understand: an honest range, reasons in plain words, a person in the loop.",
    notes:
      "Thin-file borrowers get refused because lenders cannot see them. CreditSetu scores everyday signals (recharges, payments, stock) and explains every decision. The card is a real Credit Passport from the API.",
    duration: 10_000,
    beats: [{ at: 0, spotlight: ".cs-landing__hero-copy" }, { at: 4_000, spotlight: ".cs-landing__showcase" }],
  },
  {
    id: "theater",
    title: "Asha's decision",
    route: "/result",
    role: "applicant",
    caption: "Asha sees how her decision was made: from her signals, through the model, to a range, never one exact number.",
    notes:
      "This is the applicant's view. The Decision Theater plays the four beats: inputs, the model, the honest range, the outcome. Her estimate sits right on the policy lines, so a person reviews it instead of the model deciding alone.",
    duration: 20_000,
    beats: [
      { at: 0, spotlight: "[data-theater]", action: "replay-theater" },
      { at: 12_000, spotlight: ".cs-result__reasons", caption: "The reasons, in plain words, each with the direction it pushed." },
    ],
  },
  {
    id: "whatif",
    title: "What if?",
    route: "/improve",
    role: "applicant",
    caption: "Move one habit and watch her place among similar applicants move.",
    notes:
      "The what-if never saves anything: it re-scores edited inputs. More frequent digital payments move Asha's dot toward people who were approved. Similarity is not risk: the map is about inputs, not scores.",
    duration: 15_000,
    beats: [
      { at: 0, spotlight: ".cs-improve__whatif" },
      { at: 1_500, action: "move-whatif" },
      { at: 5_000, spotlight: ".cs-improve__people", caption: "Her dot moves toward applicants like her who were approved." },
    ],
  },
  {
    id: "passport",
    title: "A passport anyone can verify",
    route: "/passport",
    role: "applicant",
    caption: "Her Credit Passport carries a code anyone can check against the tamper-evident record.",
    notes:
      "The code is a SHA-256 of the immutable score record. A lender or the applicant can verify it; the check returns only the band, range and model version, never her data.",
    duration: 10_000,
    beats: [
      { at: 0, spotlight: ".cs-passport__verify" },
      { at: 2_500, action: "verify-passport", caption: "Checked: it matches a recorded decision." },
    ],
  },
  {
    id: "officer-feed",
    title: "The officer's live board",
    route: "/officer/overview",
    role: "officer",
    caption: "The officer sees decisions as they happen, what is waiting too long, and whether the model is drifting.",
    notes:
      "Every number on this board comes from the database. Refers older than 24 hours are flagged, escalations and applicant review requests surface here, and the model-health badge turns to Drift when more than one model version is in the log.",
    duration: 10_000,
    beats: [
      { at: 0, spotlight: ".cs-overview__feed", action: "simulate" },
      { at: 5_500, spotlight: ".cs-overview__attention", caption: "What needs a person now: ageing refers and review requests." },
    ],
  },
  {
    id: "override",
    title: "A person decides",
    route: "/officer/queue?ref=DEMO-DASH",
    role: "officer",
    caption: "Asha's case is too close to call, so an officer decides, with a reason that goes into the ledger.",
    notes:
      "Overrides never edit the model's decision: they append an event with the reason, the officer and the model version in force. In the public demo nothing is saved; locally the override is written and the applicant sees it on her timeline.",
    duration: 10_000,
    beats: [
      { at: 0, spotlight: ".cs-case__override" },
      { at: 2_000, spotlight: ".cs-dialog", action: "open-override", caption: "Every override needs a reason. In this demo it is not saved." },
      { at: 8_000, spotlight: ".cs-case__override", action: "close-override" },
    ],
  },
  {
    id: "fairness",
    title: "Checked for fairness",
    route: "/research/fairness",
    role: "researcher",
    caption: "Four synthetic worlds with a known answer: the audit flags the biased ones and stays quiet on the fair ones.",
    notes:
      "The flag rule was frozen before the reported run. Here it replays on the measurement-bias world: the gaps are large and not noise, and the calibration gap shows the rural group is under-scored.",
    duration: 10_000,
    beats: [
      { at: 0, spotlight: ".cs-gapbars" },
      { at: 3_000, spotlight: ".cs-replay", action: "replay-rule" },
    ],
  },
  {
    id: "close",
    title: "CreditSetu",
    route: "/research/fairness",
    role: "researcher",
    caption: "Explained, honest about uncertainty, checked for fairness, with a person in the loop. All on synthetic data.",
    notes: "Close: every number you saw came from the API or a registered claim. Invite questions; offer the QR code to try it on a phone.",
    duration: 5_000,
    beats: [{ at: 0 }],
  },
];

export const TOTAL_MS = DEMO_SCRIPT.reduce((sum, s) => sum + s.duration, 0);
