import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import "../i18n";
import { formatFeature } from "../api";
import { ApplicationInputs } from "./ResultPage";

const features = {
  recharge_interval_cv: 0.08,
  transaction_frequency: 3,
  transaction_amount_stability: 0.7,
  inventory_turnover_sim: 1.5,
  digital_engagement_score: 0.02,
  loan_amount_requested: 55000,
  business_vintage_months: 3,
};

describe("Your application on My result", () => {
  it("shows the loan amount requested first, then the inputs the model used", () => {
    render(<ApplicationInputs features={features} />);
    const section = screen.getByRole("region", { name: "Your application" });
    const terms = within(section).getAllByRole("term").map((el) => el.textContent);
    expect(terms[0]).toBe("Loan amount requested");
    expect(terms).toHaveLength(7);
    expect(within(section).getByText(formatFeature("loan_amount_requested", 55000))).toBeInTheDocument();
    expect(within(section).getByText(/synthetic data in this prototype/)).toBeInTheDocument();
  });

  it("renders nothing without recorded inputs", () => {
    const { container } = render(<ApplicationInputs features={{}} />);
    expect(container).toBeEmptyDOMElement();
  });
});
