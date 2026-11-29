import { AnimatePresence } from "../motion";
import { Link } from "react-router-dom";
import { useId, useState } from "react";
import { FileText, Languages, LogOut } from "lucide-react";
import {
  AvatarMenu,
  Badge,
  BandGauge,
  Button,
  Card,
  Coachmark,
  CommandPalette,
  DataTable,
  Dialog,
  Drawer,
  EmptyState,
  FactorChip,
  Input,
  LanguageTile,
  Pill,
  Popover,
  Select,
  Skeleton,
  Sparkline,
  Stepper,
  StepGoal,
  Switch,
  SyntheticStrip,
  Tabs,
  Toast,
  Tooltip,
  WaterfallChart,
  type Column,
  type ToastTone,
} from "../components/ui";
import { PICTOGRAMS, Pictogram } from "./pictograms";
import { SetuMark } from "./logo";
import type { Theme } from "../theme";

type Density = "comfortable" | "compact";

interface QueueRow {
  id: string;
  reference: string;
  amount: number;
  decision: "approve" | "refer" | "reject";
}

const QUEUE_ROWS: QueueRow[] = [
  { id: "CS-1042", reference: "Asha Verma", amount: 180000, decision: "approve" },
  { id: "CS-1043", reference: "Rohan Iyer", amount: 240000, decision: "refer" },
  { id: "CS-1044", reference: "Meera Nair", amount: 95000, decision: "reject" },
];

const LANGUAGES = [
  { code: "en", native: "English", label: "English" },
  { code: "hi", native: "हिन्दी", label: "Hindi" },
  { code: "ta", native: "தமிழ்", label: "Tamil" },
  { code: "kn", native: "ಕನ್ನಡ", label: "Kannada" },
];

const INR = new Intl.NumberFormat("en-IN");

function formatInr(value: number): string {
  return `₹${INR.format(value)}`;
}

/** Controlled rupee field: digits in, Indian grouping out, valid error case. */
function MoneyInput() {
  const [digits, setDigits] = useState("20000");
  const amount = Number(digits || 0);
  const invalid = digits.length > 0 && (amount < 25000 || amount > 500000);

  return (
    <Input
      label="Requested amount"
      prefix="₹"
      inputMode="numeric"
      autoComplete="off"
      value={digits ? INR.format(amount) : ""}
      onChange={(event) => setDigits(event.target.value.replace(/\D/g, "").slice(0, 7))}
      error={invalid ? `Amount must be between ${formatInr(25000)} and ${formatInr(500000)}.` : undefined}
      hint={`Digits are grouped with Intl.NumberFormat("en-IN") — ${formatInr(180000)}.`}
    />
  );
}

export function DesignPage() {
  return (
    <div className="cs-page">
      <header className="cs-hero">
        <div className="cs-card cs-hero__card">
          <p className="cs-eyebrow">ui-v3 · design system</p>
          <h1>One system, two densities, day and night</h1>
          <p className="cs-lede">
            Every value below comes from <code>design/tokens.css</code>. Raw colours are blocked by
            the lint step, contrast is gated in CI, and both themes are axe-scanned.
          </p>
          <p>
            <Link className="cs-link" to="/design/motion">
              Motion presets, with replay
            </Link>
          </p>
          <div className="cs-row" style={{ marginTop: "var(--space-4)" }}>
            <Pill>Contrast gated</Pill>
            <Pill>Axe checked</Pill>
            <Pill>Reduced motion</Pill>
            <Pill>Two densities</Pill>
          </div>
        </div>
      </header>

      <div className="cs-theme-grid" style={{ marginTop: "var(--space-6)" }}>
        <ThemePanel
          theme="day"
          title="Day"
          meta="Applicant default · comfortable 17px / 1.6"
          defaultDensity="comfortable"
        />
        <ThemePanel
          theme="night"
          title="Night"
          meta="Officer & researcher default · compact 14px / 1.5"
          defaultDensity="compact"
        />
      </div>
    </div>
  );
}

function ThemePanel({
  theme,
  title,
  meta,
  defaultDensity,
}: {
  theme: Theme;
  title: string;
  meta: string;
  defaultDensity: Density;
}) {
  const headingId = useId();
  const [density, setDensity] = useState<Density>(defaultDensity);

  return (
    <section
      className="cs-theme-panel"
      data-theme={theme}
      data-density={density}
      aria-labelledby={headingId}
    >
      <div className="cs-theme-panel__head">
        <div>
          <h2 className="cs-theme-panel__title" id={headingId}>
            {title}
          </h2>
          <p className="cs-theme-panel__meta">{meta}</p>
        </div>
        <div className="cs-row">
          <div className="cs-density" role="group" aria-label={`${title} density`}>
            <button
              className="cs-density__btn"
              type="button"
              aria-pressed={density === "comfortable"}
              onClick={() => setDensity("comfortable")}
            >
              Comfortable 48
            </button>
            <button
              className="cs-density__btn"
              type="button"
              aria-pressed={density === "compact"}
              onClick={() => setDensity("compact")}
            >
              Compact 36
            </button>
          </div>
          <Pill>{theme}</Pill>
        </div>
      </div>
      <ComponentGallery theme={theme} density={density} enableShortcut={theme === "day"} />
    </section>
  );
}

function ComponentGallery({
  theme,
  density,
  enableShortcut,
}: {
  theme: Theme;
  density: Density;
  enableShortcut: boolean;
}) {
  const [notify, setNotify] = useState(true);
  const [quiet, setQuiet] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selected, setSelected] = useState<string | number | null>("CS-1043");
  const [toastTone, setToastTone] = useState<ToastTone | null>(null);
  const [language, setLanguage] = useState("hi");
  const [command, setCommand] = useState<string | null>(null);

  const columns: Column<QueueRow>[] = [
    { id: "reference", header: "Reference", cell: (row) => row.reference },
    { id: "amount", header: "Amount", align: "right", cell: (row) => formatInr(row.amount) },
    { id: "decision", header: "Decision", cell: (row) => <Badge status={row.decision} /> },
  ];

  return (
    <>
      <section className="cs-section">
        <h3 className="cs-section__title">Synthetic data strip · 36px</h3>
        <SyntheticStrip />
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">Button</h3>
        <div className="cs-row">
          <Button>Approve application</Button>
          <Button variant="secondary">Review later</Button>
          <Button variant="ghost">Cancel</Button>
          <Button variant="danger">Decline</Button>
          <Button variant="secondary" disabled>
            Disabled
          </Button>
        </div>
        <p className="cs-caption" style={{ marginTop: "var(--space-2)" }}>
          Controls are {density === "comfortable" ? "48" : "36"}px tall with a 12px radius. In night,
          primary hover/focus carries a 24px accent glow.
        </p>
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">Input · Select</h3>
        <div className="cs-grid-2">
          <MoneyInput />
          <Input
            label="Applicant reference"
            placeholder="CS-1042"
            hint="Use the reference printed on the application."
          />
          <Select
            label="Preferred language"
            value={language}
            onChange={(event) => setLanguage(event.target.value)}
            hint="Copies of the decision use this language."
            options={[
              { value: "en", label: "English" },
              { value: "hi", label: "हिन्दी" },
              { value: "ta", label: "தமிழ்" },
              { value: "te", label: "తెలుగు" },
              { value: "kn", label: "ಕನ್ನಡ" },
            ]}
          />
          <Select
            label="Decision"
            defaultValue="refer"
            options={[
              { value: "approve", label: "Approve" },
              { value: "refer", label: "Refer" },
              { value: "reject", label: "Decline" },
            ]}
          />
        </div>
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">Switch</h3>
        <div className="cs-stack">
          <Switch
            checked={notify}
            onChange={setNotify}
            label="Notify me when a decision is ready"
            description="SMS and email, one message per decision."
          />
          <Switch
            checked={quiet}
            onChange={setQuiet}
            label="Quiet hours"
            description="Hold messages until 8am."
          />
          <Switch checked={false} onChange={() => undefined} label="Locked by policy" disabled />
        </div>
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">Card · Pill · Badge</h3>
        <div className="cs-grid-2">
          <Card title="Decision summary">
            <p>
              Approved at 0.83 probability. Reasons and recourse are available to the applicant in
              her preferred language.
            </p>
            <div className="cs-row" style={{ marginTop: "var(--space-4)" }}>
              <Badge status="approve" />
              <Badge status="refer" />
              <Badge status="reject" />
            </div>
          </Card>
          <Card title="Queue labels" flat>
            <div className="cs-row">
              <Pill>New</Pill>
              <Pill>Assigned to Rohan</Pill>
              <Pill>Needs review</Pill>
            </div>
            <p style={{ marginTop: "var(--space-3)" }}>
              Pills are metadata; badges carry a decision and always include an icon.
            </p>
          </Card>
        </div>
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">Tabs</h3>
        <Tabs
          label="Application detail"
          items={[
            {
              id: "summary",
              label: "Summary",
              content:
                "Cash-flow stability and digital engagement carry the most weight for this application.",
            },
            {
              id: "reasons",
              label: "Reasons",
              content:
                "Three factors lowered the score; two of them are actionable within 90 days.",
            },
            {
              id: "history",
              label: "History",
              content: "Last scored 14 days ago at 0.71. No overrides have been recorded.",
            },
          ]}
        />
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">Tooltip · Popover · Coachmark · Dialog · Drawer</h3>
        <div className="cs-row">
          <Tooltip content="The policy explains which factors can be changed and which cannot.">
            <Button variant="secondary">Policy help</Button>
          </Tooltip>
          <Popover label="Score details" title="How the band is built">
            A 95% range from the calibrated model’s reliability on similar past cases.
          </Popover>
          <Button variant="secondary" onClick={() => setDialogOpen(true)}>
            Open dialog
          </Button>
          <Button variant="secondary" onClick={() => setDrawerOpen(true)}>
            Open drawer
          </Button>
        </div>

        <div className="cs-design__coach">
          <Coachmark
            title="New: voice commands"
            anchor={<Button variant="secondary">Voice tip</Button>}
            placement="bottom"
          >
            Say “open why” or “read aloud” to move around this page hands-free.
          </Coachmark>
        </div>

        <Dialog
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          title="Override this decision?"
          footer={
            <>
              <Button variant="ghost" onClick={() => setDialogOpen(false)}>
                Cancel
              </Button>
              <Button variant="danger" onClick={() => setDialogOpen(false)}>
                Confirm override
              </Button>
            </>
          }
        >
          <p>
            Overrides are written to the audit trail with your name, the reason, the model version
            and the thresholds in force. The applicant is notified.
          </p>
          <div style={{ marginTop: "var(--space-4)" }}>
            <Input label="Reason for override" placeholder="Explain the decision" />
          </div>
        </Dialog>

        <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} title="Applicant summary">
          <p>
            Asha Verma · CS-1042 · scored 14 Nov 2026. Stable recharge intervals, moderate
            transaction frequency, and a requested amount above the peer band.
          </p>
          <div className="cs-row" style={{ marginTop: "var(--space-4)" }}>
            <Badge status="approve" />
            <Pill>Model v2.3</Pill>
          </div>
        </Drawer>
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">Toast</h3>
        <div className="cs-stack">
          <Toast tone="approve">Asha Verma's application is approved and ready to disburse.</Toast>
          <Toast tone="refer">Rohan Iyer needs a manual review before a final decision.</Toast>
          <div className="cs-row">
            <Button variant="secondary" onClick={() => setToastTone("reject")}>
              Show reject toast
            </Button>
            <Button variant="ghost" onClick={() => setToastTone("info")}>
              Show info toast
            </Button>
          </div>
          <AnimatePresence>
            {toastTone ? (
              <Toast key={toastTone} tone={toastTone} onDismiss={() => setToastTone(null)}>
                This notification can be dismissed with the close button.
              </Toast>
            ) : null}
          </AnimatePresence>
        </div>
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">Skeleton</h3>
        <Card>
          <div className="cs-row" style={{ alignItems: "flex-start", flexWrap: "nowrap" }}>
            <Skeleton width={44} height={44} circle />
            <div style={{ flex: 1 }}>
              <Skeleton width="55%" height={14} />
              <div style={{ height: "var(--space-2)" }} />
              <Skeleton height={12} />
              <div style={{ height: "var(--space-2)" }} />
              <Skeleton width="80%" height={12} />
            </div>
          </div>
        </Card>
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">EmptyState</h3>
        <EmptyState
          icon={<Pictogram name="document" size={22} />}
          title="No applications match"
          description="Adjust the filters or clear the decision type to see the full queue."
          action={
            <Button variant="secondary" size="sm">
              Clear filters
            </Button>
          }
        />
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">Stepper · horizontal and vertical</h3>
        <Stepper
          current={1}
          steps={[
            { label: "Consent", description: "Data use accepted" },
            { label: "Scored", description: "Model v2.3" },
            { label: "Review", description: "Officer check" },
            { label: "Decision", description: "Applicant notified" },
          ]}
        />
        <div style={{ marginTop: "var(--space-6)" }}>
          <Stepper
            current={2}
            orientation="vertical"
            label="Review progress"
            steps={[
              { label: "Consent", description: "Data use accepted" },
              { label: "Scored", description: "Model v2.3" },
              { label: "Review", description: "Officer check" },
              { label: "Decision", description: "Applicant notified" },
            ]}
          />
        </div>
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">DataTable</h3>
        <DataTable
          caption="Decision queue"
          columns={columns}
          rows={QUEUE_ROWS}
          getRowId={(row) => row.id}
          selectedId={selected}
          onRowActivate={(row) => setSelected(row.id)}
        />
        <p className="cs-caption" style={{ marginTop: "var(--space-2)" }}>
          Rows are keyboard focusable; Enter or Space selects a row.
        </p>
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">BandGauge · Sparkline</h3>
        <div className="cs-grid-2">
          <Card title="Repayment probability">
            <BandGauge
              value={0.755}
              low={0.72}
              high={0.79}
              thresholds={{ refer: 0.6, approve: 0.8 }}
              ghost={0.74}
            />
            <p className="cs-caption" style={{ marginTop: "var(--space-3)" }}>
              Range, not a point. The dashed ghost is the previous score.
            </p>
          </Card>
          <Card title="With the “Why a range?” popover">
            <BandGauge
              value={0.755}
              low={0.72}
              high={0.79}
              thresholds={{ refer: 0.6, approve: 0.8 }}
              size="sm"
              sampleSize={412}
              explain
            />
          </Card>
        </div>

        <div className="cs-grid-2" style={{ marginTop: "var(--space-4)" }}>
          <Card title="Range crosses a threshold">
            <BandGauge
              value={0.8}
              low={0.78}
              high={0.82}
              thresholds={{ refer: 0.6, approve: 0.8 }}
              size="sm"
            />
            <p className="cs-caption" style={{ marginTop: "var(--space-2)" }}>
              Overlaps the approve tick, so the caption says “Too close to call”.
            </p>
          </Card>
          <Card title="Score trend">
            <Sparkline
              points={[0.61, 0.64, 0.62, 0.68, 0.7, 0.69, 0.72]}
              label="Probability over seven scores"
            />
            <p className="cs-caption" style={{ marginTop: "var(--space-2)" }}>
              Seven scores · latest 0.72. Accent→cyan gradient stroke.
            </p>
          </Card>
        </div>
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">FactorChip</h3>
        <div className="cs-grid-2">
          <FactorChip pictogram="phone-recharge" direction="helps">
            Recharge timing is steady every month
          </FactorChip>
          <FactorChip pictogram="stock-boxes" direction="helps">
            Stock turnover is improving this quarter
          </FactorChip>
          <FactorChip pictogram="rupee" direction="holds-back">
            Loan amount is above the peer band
          </FactorChip>
          <FactorChip pictogram="calendar" direction="holds-back">
            Short business history, under two years
          </FactorChip>
        </div>
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">StepGoal</h3>
        <StepGoal
          title="Complete your application"
          value={3}
          max={4}
          action="Add your Udyam number to unlock a better rate."
        />
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">AvatarMenu</h3>
        <AvatarMenu
          name="Asha Verma"
          role="Applicant"
          items={[
            { label: "Application summary", onSelect: () => undefined, Icon: FileText },
            { label: "Change language", onSelect: () => undefined, Icon: Languages },
            { label: "Sign out", onSelect: () => undefined, Icon: LogOut },
          ]}
        />
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">LanguageTile</h3>
        <div className="cs-lang-grid">
          {LANGUAGES.map((item) => (
            <LanguageTile
              key={item.code}
              code={item.code}
              native={item.native}
              label={item.label}
              selected={language === item.code}
              onSelect={setLanguage}
            />
          ))}
        </div>
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">WaterfallChart</h3>
        <Card>
          <WaterfallChart
            start={50}
            format={(value) => value.toFixed(0)}
            caption="Gallery sample: score points from a baseline of 50"
            contributions={[
              { label: "Recharge regularity", points: 8 },
              { label: "Digital engagement", points: 5 },
              { label: "Requested amount", points: -7 },
              { label: "Business vintage", points: 3 },
            ]}
          />
        </Card>
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">
          CommandPalette {enableShortcut ? "· Ctrl/Cmd+K enabled" : "· click to open"}
        </h3>
        <CommandPalette
          shortcut={enableShortcut}
          items={[
            { id: "memo", label: "Export decision memo", hint: "PDF" },
            { id: "language", label: "Change language", hint: "7 languages" },
            { id: "audit", label: "Open audit trail", hint: "Officer" },
            { id: "model", label: "Read the model card", hint: "Docs" },
          ]}
          onSelect={(item) => setCommand(item.label)}
        />
        {command ? <p className="cs-caption">Last command: {command}</p> : null}
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">Pictograms · 12 line icons</h3>
        <div className="cs-pictograms">
          {PICTOGRAMS.map((item) => (
            <div className="cs-pictogram" key={item.name}>
              <Pictogram name={item.name} title={item.label} size={28} />
              <span className="cs-pictogram__label">{item.label}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="cs-section">
        <h3 className="cs-section__title">Logomark · light and dark</h3>
        <div className="cs-logo-grid">
          <div className="cs-logo-card">
            <SetuMark variant="light" size={56} />
            <span className="cs-logo-card__label">Light tile · on surface</span>
          </div>
          <div className="cs-logo-card cs-logo-card--dark">
            <SetuMark variant="dark" size={56} />
            <span className="cs-logo-card__label">Dark tile · on page background</span>
          </div>
        </div>
        <div className="cs-row" style={{ marginTop: "var(--space-3)" }}>
          <span className="cs-swatch cs-swatch--bg" aria-hidden="true" />
          <span className="cs-caption">Favicon: /favicon.svg</span>
          <span className="cs-swatch cs-swatch--accent" aria-hidden="true" />
          <span className="cs-caption">Accent</span>
          <span className="cs-swatch cs-swatch--cyan" aria-hidden="true" />
          <span className="cs-caption">Cyan</span>
          <span className="cs-caption">Theme: {theme}</span>
        </div>
      </section>
    </>
  );
}
