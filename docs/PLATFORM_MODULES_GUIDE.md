# CreditSetu Platform: user guide and decision logic

This guide explains how to use four modules and how to read what they show. Every rule below is
what the platform actually enforces; `tests/test_guide_logic.py` and the existing platform tests
check them, so a change that breaks a rule here fails the test suite. All data is synthetic.

1. [Cohort intelligence](#1-cohort-intelligence)
2. [Credit workflow and its 7 tabs](#2-credit-workflow-and-its-7-tabs)
3. [Financial planning lab](#3-financial-planning-lab)
4. [Loans and repayments (portfolio)](#4-loans-and-repayments-portfolio)

---

## 1. Cohort intelligence

**Who:** bank staff (loan officer, supervisor, compliance officer, administrator).
**Purpose:** compare a business with similar businesses instead of judging it alone, find strong
performers and outliers, and keep the team's review notes in one place.

### 1.1 Define a cohort
* **Dynamic filter:** give a **Sector** and/or a **District**. The match ignores capital letters but
  must otherwise be exact. Membership updates by itself as matching enterprises are added.
  Use it to follow a segment, for example retail shops in Bengaluru Urban.
* **Fixed membership:** tick the exact enterprises. The list never changes on its own.
  Use it for a specific batch, such as one loan programme.
* Name the cohort and choose **Save cohort**; it opens straight away.

### 1.2 Saved cohort definitions
Lists the cohorts you created and those a colleague shared with you (marked *shared*). Choose a
row to open it. The first saved cohort opens automatically.

### 1.3 Member ledger summary
Every enterprise in the cohort **that you are authorised to see** is listed. A shared cohort never
shows a colleague's enterprises that are not assigned to you. The figures use **business
accounts only**: personal accounts are left out, and transfers between accounts are not counted
as income or expense.

| Figure | Meaning |
|---|---|
| Income | Recorded business inflows |
| Expense | Recorded business outflows |
| Cash flow | Income − Expense |
| Cash balance | Opening balances of the business accounts + cash flow |

### 1.4 Statistics and peer comparison
**Analyse metric** switches between net cash flow, total income, total expense and cash balance.

* **Small-cohort warning (n < 5):** treat the spread figures as rough indications only.
* **Mean:** the average. **Median:** the middle business. If the mean is well above the median, a
  few large businesses pull the average up, so use the median as the typical value.
* **Mode (~₹5k band):** values are rounded to the nearest ₹5,000 and the most common band is shown
  with its count, for example "3 of 10 members".
* **Std dev and variance:** how uneven the group is. They describe this cohort as a whole
  (divided by n), not an estimate for a wider population.
* **Range:** highest minus lowest, with both ends shown.

**Z-score chart and inference table.** Z = (value − mean) / std dev.

| Z-score | Label | How to use it |
|---|---|---|
| +1 or more | Outperformer | A benchmark or a candidate for growth credit |
| between −1 and +1 | Normal band | In line with peers |
| −1 or less | Watchlist | Check the cash flow and follow up |

When every member has the same value, all Z-scores are 0. For **Total expense**, a high Z-score
means the business spends more than its peers, so read its operating margin alongside it.

**Operating margin %** = (Income − Expense) / Income. A business with no recorded income shows
0 %. High sales with a near-zero or negative margin leave little room for a loan instalment.

**Income vs Expense** shows each enterprise's income and expense bars side by side.

**Chart selection:** click any bar in the three charts to select that enterprise. It is then
pre-selected as the cohort member in the review form.

### 1.5 Review notes and sharing
* **Review agenda and follow-ups:** choose the member, an entry type (**Agenda**, **Finding** or
  **Follow up**), write the note (at least 4 characters) and post it. The table shows the
  enterprise, the author's name, the type, the note and the time. You can only post about an
  enterprise that is in the cohort and assigned to you.
* **Share cohort review:** shown to the cohort's owner only. Pick a **colleague** by name from the
  list of active staff; applicants cannot be chosen. The colleague can then open the cohort and
  add notes, but still sees only enterprises assigned to them.

---

## 2. Credit workflow and its 7 tabs

**Purpose:** take a loan application through every check, review and sign-off in the right order.

### 2.0 Who sees what
* **Applicants** submit applications and see their status only: *Submitted*, *In review* or
  *Review complete*. Tasks, comments and staff notes are never sent to them.
* **When an applicant submits**, every active supervisor and compliance officer, plus the loan
  officer with the fewest cases, is given access to that enterprise. The application reaches the
  review team without an administrator assigning it by hand, and each grant is audited.
* **Scoring on submission.** The applicant's form asks for the amount (₹5,000 to ₹1,50,000, the
  range the model covers), the term, the purpose and consent. With consent the request is scored
  once by the served model: the amount comes from the form, the business age from the enterprise's
  established date, digital transactions per month and amount variability from its business bank
  and wallet records (transfers excluded; at least 10 transactions over about a month), and the
  remaining three inputs from connected data sources (synthetic in this prototype). Every input is
  stored with its source. The scored case appears in the officer queue and on the applicant's Home
  and My result, and the workflow links to it. Without consent the application is filed unscored.
* **Staff** see the 7 tabs and a status bar:
  * **Live connection / Reconnecting:** other reviewers' changes appear without reloading.
  * **Revision:** increases with every change. If two people edit at once, the second is asked to
    reload the latest revision instead of overwriting the first.
  * **% complete:** the share of tasks marked *Completed*.
  * **Critical path (hours):** the longest chain of dependent tasks; a delay on it delays the decision.
  * **Selected:** the task the Task & Peer Review, Disclosure Screening and Evidence Files tabs act on.
* At the top of the workspace a role strip states your role and what it can and cannot do.

### Tab 1: Graph
* Each box is a task. Its subtitle says **Ready** (all prerequisites done, so work can start) or the
  task's status. Boxes on the critical path are highlighted.
* A new application starts from the standard six-task flow: *Application received* → *Financial
  validation* → *Credit assessment*, and *Application received* → *Document verification* →
  *Compliance review*; both branches end in *Human review complete*. The seeded demo enterprises
  use a published eight-stage template instead (for example "Full 8-Stage Underwriting DAG").
* **Click** a box to select it. **Drag** boxes to tidy the layout; positions are saved.
* **Add a dependency** by dragging from one box to another or with **Add dependency (edge)**.
  A dependency into a task that has already started is refused, and so is a loop.
  Remove one by selecting the arrow and pressing Delete.
* **Add review task (node):** a name and estimated hours. Specialised task types need a supervisor.
* **Publish template version** (supervisor or administrator): saves this structure for future applications.
* **Submit an application** (staff): title, requested amount, term, linked assessment, purpose and
  an optional template. An application scored on submission shows a link to its case in the Queue.
  **Application queue:** every application of the enterprise; click to open.

### Tab 2: Task table
Task, status (**Ready** where work can start), assigned officer (or *Unassigned*) and hours.
Click a task to select it.

### Tab 3: Stage board
Tasks grouped by status; only statuses that currently have tasks are shown. Look at *Awaiting
evidence* and *Awaiting review* first to unblock cases.

### Tab 4: Activity
* **Messages:** comments from the review team. Each shows the author's name and role and, when it
  is about a task, that task. Comments can still be added after the review is complete.
* **Execution events:** every change with its revision, the task it touched and who made it.
  Runs of graph rearranging are shown as one line ("Graph layout rearranged · revs 14–25").

### Tab 5: Task & Peer Review
A line under the task title says whether **you** can act on it and, if not, who can.
The rules the server enforces:
* A task cannot start or complete until all its prerequisites are complete.
* Once assigned, only that officer or a supervisor/administrator can edit it. Only a
  supervisor/administrator can reassign it or change its requirements.
* **Compliance** tasks are completed by a compliance officer, supervisor or administrator.
* **Decision and supervisor** tasks are completed by a supervisor or administrator. Every mandatory
  task must lead into *Human review complete*, so it can only finish after all of them.
* A task that requires evidence needs an **evidence note** before it can be completed.
* Only a supervisor/administrator may skip or cancel a task, and only an optional one.
* When the final review task completes, the workflow becomes **Review complete** and only
  comments and layout can change.

**Peer review:** choose a reviewer from the enterprise's review team who is neither you nor the
assigned officer, and say what to check. Until they respond, the task cannot be completed. The
reviewer answers with findings and a recommendation: **Proceed**, **Request evidence** or
**Escalate**.

### Tab 6: Disclosure Screening
Select a task first. Enter the **document date** and paste the disclosure text (25 to 40,000
characters), then **Screen disclosure text**. Four terms are checked: **Key Facts Statement**,
**Annual percentage rate**, **Cooling-off period** and **Grievance contact**.
* **Disclosure term found:** shows the matching words and the RBI clause in force on that date. Read
  both; a passing mention is not the same as a correct disclosure.
* **Check possible omission:** the term was not found. Check the original document.
* **No matching indexed clause:** no indexed clause applies to that date.
Compliance officers, supervisors and administrators can **record a finding** on a row. It is saved
with the official citation and appears on the task.

### Tab 7: Evidence Files
Select a task first. Attach a **PDF, PNG or JPEG of up to 5 MB**. The file type is checked from its
content, not its name. Each file shows its name, task, size and SHA-256 fingerprint, so anyone can
confirm it has not changed.

---

## 3. Financial planning lab

**Purpose:** before taking or approving a loan, find the instalment, the cash left after paying
it, and whether the business still copes when sales fall or costs rise.

### 3.1 New stress scenario
1. Choose the enterprise. Income and expense start from its recorded monthly averages.
2. **Optional, official inflation:** open the planning lab from *Economic newsroom → Indicator
   explorer → Review as a planning assumption*. Tick **Use this value as an illustrative expense
   shock** to set the expense change to that year's World Bank CPI inflation for India. The saved
   scenario records the source, and the server refuses it if the value was edited afterwards.
3. Loan terms: name, amount, annual interest (%) and months.
4. Current monthly income and expense, before the new instalment.
5. Shocks, as fractions: **Revenue change** −0.2 means a 20 % fall (allowed −1 to +1);
   **Expense change** 0.1 means a 10 % rise (allowed −1 to +3).
6. Optional expansion: **Investment cost**, **Extra monthly income** and **Extra monthly expense**
   when the loan pays for something that changes the business's cash.
7. **Calculate and save.**

### 3.2 Reading the result
| Figure | Meaning |
|---|---|
| Monthly payment | The fixed instalment (EMI) |
| Total interest | Interest over the whole term. Compare it with the amount borrowed |
| Cash after payment | Income − expense − instalment in a normal month |
| Stressed cash after payment | The same in the stressed month |
| Cash after payment, with the expansion | Normal month plus the expansion's extra income minus its extra expense, after the instalment (shown when an expansion was entered) |
| Investment paid back in … months | Investment cost ÷ the expansion's extra monthly cash (shown when that is positive) |
| Debt-service cover | Monthly net cash ÷ instalment, normal and stressed. Below 1.0× the instalment cannot be paid from operations |

**Decision rule**, also written under every result:
* Both cash figures positive → the instalment is covered even under stress.
* Normal positive, stressed negative → covered only if nothing goes wrong; consider a smaller
  amount, a longer term or a cash reserve first.
* Normal negative → not affordable on these figures.

The **remaining balance chart** shows the principal falling to zero, and **Export payment
schedule** downloads month, payment, principal, interest and balance as CSV.
**Saved scenarios** compares normal and stressed cash for every scenario, and stressed months
below zero are highlighted.

---

## 4. Loans and repayments (portfolio)

**Purpose:** the servicing record of each loan: what was due, what was paid, what is overdue and
what is still owed.

### 4.1 Where loan accounts come from
* **A debt the business owner records** (My business → Registry → Debts) with a monthly payment
  larger than its monthly interest gets a linked loan account automatically. Its term comes from the
  principal, rate and payment, and its first instalment falls due next month. A debt whose payment
  does not cover the interest gets no schedule, and the page says so.
* **Staff can register a loan account** directly with a reference, principal, annual rate, term and
  first due date.

### 4.2 Recording repayments
* Choose the loan, the amount, the date paid (never in the future) and a receipt reference
  (UPI/UTR or receipt number). Staff can record on any loan of an enterprise they are assigned to;
  the business owner can record on the loans that track their own debts.
* The **same reference on the same loan is refused**, so a payment is never counted twice.
* Payments that would exceed everything scheduled for the loan are refused.
* Once a debt has repayments, its principal, rate and monthly payment cannot change, and it cannot
  be deleted. A repayment can be deleted to correct a mistake; every deletion is written to the
  audit timeline.

### 4.3 Reading the servicing position
The **As of** date (default today) moves the view to any past day. Only payments made on or before
it count.

| Figure | Meaning |
|---|---|
| Principal recorded | Total original principal of the loan accounts |
| Repayments recorded | Total paid on or before the As of date |
| Scheduled arrears | Total of instalments due by that date but not paid (₹0 = up to date) |
| Outstanding principal | Principal still owed after the payments (a part payment covers interest first) |

**Paid vs overdue chart:** one pair of bars per loan, so late accounts stand out.

**Account table:** name; principal; outstanding principal; paid; **scheduled remaining**
(everything still to pay, principal and interest: total schedule − paid); **overdue** (instalments
due by the As of date − paid, never below ₹0, so paying ahead keeps it at ₹0 while scheduled
remaining falls); and the source debt when the loan tracks one.

The command centre's **Debt outstanding** uses the same outstanding-principal calculation, so the
two pages always agree. **Debt principal as recorded** is shown beside it.
