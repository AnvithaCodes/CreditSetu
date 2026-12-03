import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import "../i18n";
import en from "../locales/en.json";
import { ThemeProvider } from "../theme";
import { api, type Features, type ModelCard, type ScoreResponse, type Thresholds } from "../api";
import { buildLadder } from "./dashboard";
import { GapBridge } from "../components/applicant/GapBridge";
import { FairnessReceipt, deriveFairnessReceipt } from "../components/applicant/FairnessReceipt";
import { TeachBackCard } from "../components/applicant/TeachBackCard";
import { VerifyPage } from "../pages/VerifyPage";
import { CopilotPage } from "../pages/CopilotPage";
import { CopilotStructuredCard } from "../components/assistant/StructuredCards";
import { SetuCopilot } from "../components/assistant/SetuCopilot";
import { assistantApi, pulseDashboardElement, type CopilotCard } from "./assistant";
import * as useMyAppMod from "./useMyApplication";

const THRESHOLDS: Thresholds = { refer: 0.74, approve: 0.82 };

const FEATURES: Features = {
  age: 34,
  transaction_frequency: 12,
  transaction_amount_stability: 0.45,
  recharge_interval_cv: 0.35,
  inventory_turnover_sim: 4.5,
  digital_engagement_score: 0.62,
  loan_amount_requested: 30000,
  business_vintage_months: 36,
};

const MODEL_CARD: ModelCard = {
  model_version: "v2.4.1",
  trained_at: "2026-11-28T00:00:00Z",
  model: {
    family: "logistic_regression",
    calibration: "isotonic",
    hyperparameters: { C: 1.0 },
    tuning: "none",
    features: [
      "recharge_interval_cv",
      "transaction_frequency",
      "transaction_amount_stability",
      "inventory_turnover_sim",
      "digital_engagement_score",
      "loan_amount_requested",
      "business_vintage_months",
    ],
  },
  decision_policy: {
    approve_threshold: 0.82,
    refer_threshold: 0.74,
    rule: "three-way",
    derivation: "synthetic",
  },
  generation_params: {},
  thresholds: THRESHOLDS,
  test_metrics: {
    point: { roc_auc: 0.81 },
    ci95_block_bootstrap: {},
    ceiling_auc: 0.85,
    n_train: 1000,
    n_test: 500,
    train_base_repay_rate: 0.7,
    test_repay_rate: 0.7,
    decision_mix_test: { APPROVE: 0.3, REFER: 0.4, REJECT: 0.3 },
    test_period: ["2025-01-01", "2025-12-31"],
  },
  threshold_sensitivity: [],
  reliability: {
    bins: [
      { mean_predicted: 0.72, observed: 0.72, n: 500 },
      { mean_predicted: 0.84, observed: 0.84, n: 500 },
    ],
  },
  features: [
    { feature: "age", label: "Applicant age", unit: "years", min: 18, max: 75, actionable: false, direction: 0, recourse_weight: null, cap_frac: 0 },
    { feature: "transaction_frequency", label: "Transaction frequency", unit: "per month", min: 2, max: 60, actionable: true, direction: 1, recourse_weight: 0.5, cap_frac: 0.5 },
    { feature: "loan_amount_requested", label: "Loan amount requested", unit: "INR", min: 5000, max: 150000, actionable: true, direction: -1, recourse_weight: 1.0, cap_frac: 0.5 },
    { feature: "recharge_interval_cv", label: "Recharge variability", unit: "CV", min: 0.05, max: 1.5, actionable: true, direction: -1, recourse_weight: 0.6, cap_frac: 0.4 },
    { feature: "inventory_turnover_sim", label: "Inventory turnover", unit: "x/yr", min: 1, max: 12, actionable: true, direction: 1, recourse_weight: 0.5, cap_frac: 0.4 },
  ],
  limitations: [],
  samples: [],
  fairness_receipt: {
    context_only_features: [{ feature: "age", label: "Applicant age" }],
    excluded_attributes: ["gender", "religion", "caste", "location of residence"],
    audit_flag_rule:
      "Offline fairness audit flags disparity if |DP| or |EOD| exceeds 5 percentage points (95% CI excluding 0), or indirect under-scoring if CAL exceeds +1 percentage point above zero.",
  },
};

const SCORE: ScoreResponse = {
  score_id: 11,
  applicant_id: "app-7",
  probability: 0.72,
  raw_probability: 0.71,
  decision: "REFER",
  thresholds: THRESHOLDS,
  model_version: "v2.4.1",
  scored_at: "2026-11-28T12:00:00Z",
  explanation: {
    units: "log-odds",
    base_value: 0.5,
    margin: 0.94,
    raw_probability: 0.71,
    contributions: [
      {
        feature: "transaction_frequency",
        label: "Transaction frequency",
        unit: "per month",
        value: 12,
        shap: 0.14,
        share: 0.35,
        effect: "raises",
        reason: "Steady digital transactions help your estimate.",
      },
      {
        feature: "loan_amount_requested",
        label: "Loan amount requested",
        unit: "INR",
        value: 30000,
        shap: -0.21,
        share: 0.55,
        effect: "lowers",
        reason: "A smaller initial loan request would ease repayment burden.",
      },
    ],
  },
  stability: null,
  recourse: {
    status: "found",
    current_probability: 0.72,
    target: 0.82,
    cost: 0.45,
    new_probability: 0.83,
    violations: [],
    max_features: 3,
    changes: [
      {
        feature: "transaction_frequency",
        label: "Transaction frequency",
        unit: "per month",
        current: 12,
        suggested: 22,
        cost: 0.2,
        plain_text: "Increase monthly digital transactions from 12 to 22.",
      },
      {
        feature: "loan_amount_requested",
        label: "Loan amount requested",
        unit: "INR",
        current: 30000,
        suggested: 20000,
        cost: 0.25,
        plain_text: "Lower requested loan amount to 20,000.",
      },
    ],
  },
};

function installMatchMediaStub() {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (q: string) => ({
      matches: q.includes("prefers-reduced-motion"),
      media: q,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

describe("A4 Signature Features", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    installMatchMediaStub();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("1. Bridge Builder renders bridge span, toggles recourse planks, moves traveller, and uses non-promise copy", () => {
    const steps = buildLadder(SCORE.recourse.changes, MODEL_CARD.features);
    const { container, rerender } = render(
      <GapBridge
        range={{ estimate: 0.72, low: 0.68, high: 0.76, n: 500 }}
        thresholds={THRESHOLDS}
        steps={steps}
        whatIf={null}
        whatIfProb={null}
      />,
    );

    expect(container.querySelector(".cs-gapbridge__bridge")).toBeInTheDocument();
    const plankButtons = screen.getAllByRole("button");
    expect(plankButtons).toHaveLength(2);
    expect(plankButtons[0]).toHaveAttribute("aria-pressed", "true");
    expect(container.textContent).toContain("2 of 2 planks placed");

    fireEvent.click(plankButtons[0]);
    expect(plankButtons[0]).toHaveAttribute("aria-pressed", "false");
    expect(container.textContent).toContain("1 of 2 planks placed");

    const travellerBefore = Number(container.querySelector(".cs-gapbridge__traveller")?.getAttribute("data-traveller-x"));

    rerender(
      <GapBridge
        range={{ estimate: 0.72, low: 0.68, high: 0.76, n: 500 }}
        thresholds={THRESHOLDS}
        steps={steps}
        whatIf={{ estimate: 0.84, low: 0.8, high: 0.88, n: 500 }}
        whatIfProb={0.84}
      />,
    );

    const travellerEl = container.querySelector(".cs-gapbridge__traveller");
    const travellerAfter = Number(travellerEl?.getAttribute("data-traveller-x"));
    expect(travellerEl).toHaveClass("cs-gapbridge__traveller--moved");
    expect(travellerAfter).toBeGreaterThan(travellerBefore);
    expect(en.improve.gapNote.toLowerCase()).toContain("would improve your estimate");
  });

  it("2. Fairness receipt derives context-only age from model card and shows excluded attributes + audit rule", () => {
    const derived = deriveFairnessReceipt(MODEL_CARD);
    expect(derived.contextOnly.map((c) => c.feature)).toEqual(["age"]);
    expect(derived.excluded).toEqual(["gender", "religion", "caste", "location of residence"]);

    const { rerender, container } = render(<FairnessReceipt card={MODEL_CARD} />);
    expect(screen.getByText(/What we did not use/i)).toBeInTheDocument();
    expect(container.textContent).toContain("Applicant age (context only");
    expect(container.textContent).toContain("caste");
    expect(container.textContent).toContain("Offline fairness audit flags disparity");
    expect(container.querySelector(".cs-cardlisten")).toBeInTheDocument();

    rerender(<FairnessReceipt card={MODEL_CARD} compact id="passport-fairness" />);
    expect(container.querySelector(".cs-fairness-receipt--compact")).toBeInTheDocument();
    expect(container.textContent).toContain("Applicant age");
  });

  it("3. Public /verify/:code renders verified ledger facts with zero PII and highlights tampered state", async () => {
    const validCode = "a".repeat(64);
    const spy = vi.spyOn(api, "publicVerifyCode").mockResolvedValueOnce({
      status: "verified",
      valid: true,
      ledger_valid: true,
      tampered: false,
      band: { label: "Review band", mean_predicted: 0.72, observed: 0.72, n: 500 },
      probability_range: { low: 0.68, high: 0.76, estimate: 0.72, n: 500, confidence: 0.95 },
      model_version: "v2.4.1",
      scored_at: "2026-11-28T12:00:00Z",
      synthetic: true,
    });

    const { unmount } = render(
      <ThemeProvider role={undefined}>
        <MemoryRouter initialEntries={[`/verify/${validCode}`]}>
          <Routes>
            <Route path="/verify/:code" element={<VerifyPage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    await waitFor(() => expect(screen.getByText(/Verified ledger record/i)).toBeInTheDocument());
    expect(screen.getByText("v2.4.1")).toBeInTheDocument();
    expect(screen.getByText("68.0% – 76.0%")).toBeInTheDocument();
    expect(screen.getByText(/No personal details/i)).toBeInTheDocument();
    unmount();

    const tamperedCode = "b".repeat(64);
    spy.mockResolvedValueOnce({
      status: "tampered",
      valid: false,
      ledger_valid: false,
      tampered: true,
      ledger_reason: "Hash chain mismatch at entry 2",
      band: { label: "Review band", mean_predicted: 0.72, observed: 0.72, n: 500 },
      probability_range: { low: 0.68, high: 0.76, estimate: 0.72, n: 500, confidence: 0.95 },
      model_version: "v2.4.1",
      scored_at: "2026-11-28T12:00:00Z",
      synthetic: true,
    });

    render(
      <ThemeProvider role={undefined}>
        <MemoryRouter initialEntries={[`/verify/${tamperedCode}`]}>
          <Routes>
            <Route path="/verify/:code" element={<VerifyPage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Tampered/i));
    expect(screen.getByText(/Hash chain mismatch/i)).toBeInTheDocument();
  });

  it("4. Teach-back submits anonymised language correctness and displays clarifying feedback", async () => {
    const spy = vi.spyOn(api, "recordTeachback").mockResolvedValueOnce({
      recorded: true,
      q1_correct: true,
      q2_correct: true,
      all_correct: true,
      expected_q1: "review",
      expected_q2: "estimate_only",
    });

    render(<TeachBackCard score={SCORE} />);
    const radios = screen.getAllByRole("radio");
    // Select review band for Q1 and estimate_only for Q2
    fireEvent.click(radios[1]);
    fireEvent.click(radios[3]);
    fireEvent.click(screen.getByRole("button", { name: /Check understanding/i }));

    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    expect(spy).toHaveBeenCalledWith({
      language: "en",
      q1_choice: "review",
      q2_choice: "estimate_only",
    });
    expect(screen.getByRole("status")).toHaveTextContent(/Clear understanding/i);
  });
});

describe("A3 Credit Assistant", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    installMatchMediaStub();
    localStorage.removeItem("creditsetu-copilot-optin");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders all 5 structured cards and triggers inline interactive what-if", async () => {
    const whatIfSpy = vi.spyOn(api, "whatIf").mockResolvedValue({
      probability: 0.79,
      decision: "REFER",
      thresholds: THRESHOLDS,
      top_contributions: SCORE.explanation.contributions,
    });

    const cards: CopilotCard[] = [
      {
        type: "gauge",
        payload: {
          estimate: 0.72,
          low: 0.68,
          high: 0.76,
          n: 500,
          thresholds: THRESHOLDS,
          verdict: "in-band",
          decision: "REFER",
        },
      },
      { type: "factors", payload: { contributions: SCORE.explanation.contributions } },
      { type: "steps", payload: { status: "found", changes: SCORE.recourse.changes, features: MODEL_CARD.features } },
      {
        type: "whatif",
        payload: {
          features: FEATURES,
          baseline: FEATURES,
          baseline_probability: 0.72,
          probability: 0.72,
          thresholds: THRESHOLDS,
          catalog: MODEL_CARD.features,
        },
      },
      {
        type: "passport",
        payload: {
          applicant_id: "app-7",
          reference: "APP-007",
          generated_at: "2026-11-28T12:00:00Z",
          score_id: 11,
          decision: "REFER",
          probability: 0.72,
          synthetic: true,
          band: { label: "Review band", mean_predicted: 0.72, observed: 0.72, n: 500 },
          probability_range: { low: 0.68, high: 0.76, estimate: 0.72, n: 500, confidence: 0.95 },
          model_version: "v2.4.1",
          scored_at: "2026-11-28T12:00:00Z",
          reasons: [],
          consent_at: "2026-11-28T11:55:00Z",
          verification_code: "f".repeat(64),
        },
      },
    ];

    const { container } = render(
      <MemoryRouter>
        {cards.map((c, idx) => (
          <CopilotStructuredCard key={idx} card={c} />
        ))}
      </MemoryRouter>,
    );

    expect(container.querySelector(".cs-chatcard--gauge")).toBeInTheDocument();
    expect(container.querySelector(".cs-chatcard--factors")).toBeInTheDocument();
    expect(container.querySelector(".cs-chatcard--steps")).toBeInTheDocument();
    expect(container.querySelector(".cs-chatcard--whatif")).toBeInTheDocument();
    expect(container.querySelector(".cs-chatcard--passport")).toBeInTheDocument();

    const sliders = screen.getAllByRole("slider");
    expect(sliders.length).toBeGreaterThanOrEqual(1);
    fireEvent.change(sliders[0], { target: { value: "30" } });

    await waitFor(() => expect(whatIfSpy).toHaveBeenCalled(), { timeout: 1500 });
  });

  it("renders /help 3-pane workspace with AI badge, opt-in switch, streaming reply, Sources pulse, thumbs feedback, and delete", async () => {
    vi.spyOn(assistantApi, "preferences").mockResolvedValue({
      opt_in: true,
      ai_available: true,
      mode: "llm",
      model: "gemini-2.5-flash",
    });
    const setPrefSpy = vi.spyOn(assistantApi, "setPreferences").mockResolvedValue({
      opt_in: false,
      ai_available: true,
      mode: "llm",
    });
    vi.spyOn(assistantApi, "conversations").mockResolvedValue([]);
    vi.spyOn(assistantApi, "suggestions").mockResolvedValue({
      suggestions: ["Explain my result range", "Why did I get these reasons?"],
      context: {
        has_result: true,
        decision: "REFER",
        range: { low_pct: 68, high_pct: 76, estimate_pct: 72, sample_size_n: 500 },
        model_version: "v2.4.1",
        scored_at: "2026-11-28T12:00:00Z",
        mode: "llm",
      },
    });
    vi.spyOn(assistantApi, "streamChat").mockImplementation(async (_params, cb) => {
      cb.onMeta?.({ conversation_id: "conv-1", message_id: "msg-1", mode: "llm" });
      cb.onDelta?.("Your likelihood estimate sits between 68% and 76%.");
      cb.onSources?.([
        {
          id: "result-score",
          label: "Latest result",
          timestamp: "2026-11-28T12:00:00Z",
          model_version: "v2.4.1",
          target_route: "/help",
          target_anchor: "help-target-card",
        },
      ]);
      cb.onDone?.({
        conversation_id: "conv-1",
        message_id: "msg-1",
        mode: "llm",
        content: "Your likelihood estimate sits between 68% and 76%.",
        cards: [],
        sources: [],
        actions: [],
        suggestions: [],
      });
    });
    const fbSpy = vi.spyOn(assistantApi, "feedback").mockResolvedValue({ id: "msg-1", feedback: "up" });
    const delSpy = vi.spyOn(assistantApi, "deleteConversation").mockResolvedValue(undefined);

    const { container } = render(
      <MemoryRouter initialEntries={["/help"]}>
        <section id="help-target-card" className="cs-card">
          Target card
        </section>
        <SetuCopilot layout="workspace" />
      </MemoryRouter>,
    );

    await waitFor(() => expect(container.querySelector(".cs-copilot--workspace")).toBeInTheDocument());
    expect(container.querySelector(".cs-copilot__pane--list")).toBeInTheDocument();
    expect(container.querySelector(".cs-copilot__pane--thread")).toBeInTheDocument();
    expect(container.querySelector(".cs-copilot__pane--context")).toBeInTheDocument();
    expect(screen.getAllByText("AI").length).toBeGreaterThanOrEqual(1);

    // Send a quick question via input
    const input = screen.getByPlaceholderText(/Ask about your range/i);
    fireEvent.change(input, { target: { value: "Explain my result range" } });
    fireEvent.click(screen.getByRole("button", { name: /Send message/i }));

    await waitFor(() =>
      expect(screen.getByText(/Your likelihood estimate sits between 68% and 76%/)).toBeInTheDocument(),
    );

    // Click Sources chip and confirm target element pulses
    const srcChip = screen.getByRole("button", { name: /v2\.4\.1/i });
    fireEvent.click(srcChip);
    expect(document.getElementById("help-target-card")).toHaveClass("cs-source-pulse");

    // Pulse utility directly handles data-source-target as well
    expect(pulseDashboardElement("help-target-card")).toBe(true);

    // Thumbs up feedback
    fireEvent.click(screen.getByRole("button", { name: /^Helpful$/i }));
    await waitFor(() => expect(fbSpy).toHaveBeenCalledWith("msg-1", "up"));

    // Delete chat
    fireEvent.click(screen.getByRole("button", { name: /Delete my chat/i }));
    await waitFor(() => expect(delSpy).toHaveBeenCalledWith("conv-1"));

    // Toggle opt-in off
    const optSwitch = screen.getByRole("switch");
    fireEvent.click(optSwitch);
    await waitFor(() => expect(setPrefSpy).toHaveBeenCalledWith(false));
    expect(screen.getByText(/paused because opt-in is switched off/i)).toBeInTheDocument();
  });

  it("opens full-tab /copilot workspace with Gemini model label and navigates Back", async () => {
    vi.spyOn(useMyAppMod, "useMyApplication").mockReturnValue({
      data: null,
      score: null,
      phase: "ready",
      error: "",
      reload: vi.fn(),
      identity: null,
      session: {
        id: "u-1",
        name: "Asha Verma",
        role: "applicant",
        orgId: null,
        language: "en",
        mobile: "••••0001",
        employeeId: null,
        applicationId: null,
        demo: null,
      },
    });
    vi.spyOn(assistantApi, "preferences").mockResolvedValue({
      opt_in: true,
      ai_available: true,
      mode: "llm",
      model: "gemini-2.5-flash",
    });
    vi.spyOn(assistantApi, "conversations").mockResolvedValue([]);
    vi.spyOn(assistantApi, "suggestions").mockResolvedValue({
      suggestions: ["Explain my result range"],
      context: { has_result: false, mode: "llm" },
    });

    const { container } = render(
      <MemoryRouter initialEntries={[{ pathname: "/copilot", state: { from: "/result" } }]}>
        <Routes>
          <Route path="/copilot" element={<CopilotPage />} />
          <Route path="/result" element={<div data-testid="returned-result">Result view</div>} />
        </Routes>
      </MemoryRouter>,
    );

    // Ask Setu: the page opens in "Rules" mode; "My result" is the application assistant.
    expect(screen.getByRole("tab", { name: /^Rules$/i })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("tab", { name: /^My result$/i }));
    await waitFor(() => expect(container.querySelector(".cs-copilot-page .cs-copilot--workspace")).toBeInTheDocument());
    expect(screen.getByText("gemini-2.5-flash")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Back$/i }));
    await waitFor(() => expect(screen.getByTestId("returned-result")).toBeInTheDocument());
  });
});
