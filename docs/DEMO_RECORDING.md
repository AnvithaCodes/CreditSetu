# Screen recording: CreditSetu in 2 minutes

A shot list for a 2-minute recording: the 90-second guided demo, plus a 15 s open and a 15 s close.

## Before you record

* Run locally (`uvicorn src.api.main:app` + `npm run dev`, or the Docker image) or use the
  public URL. Reset first: `python scripts/seed_demo.py --reset` (or `POST /api/demo/reset` in
  demo mode), so the data matches this script.
* Browser window 1440 × 900, zoom 100%, night theme (the default before sign-in). Close other tabs.
* Recorder: OBS or the OS recorder at 1920 × 1080, 30 fps, system audio off. Record your voice
  separately or live, using the speaker notes (press **N** during the demo).
* Rehearse once with `localStorage.setItem("creditsetu-tour-speed", "3")` in the console, then
  remove it: the recording must run at real speed.

## Shot list

| Time | Screen | Say |
|---|---|---|
| 0:00–0:15 | Landing page, still. Move the pointer to **Run the 90-second demo**. | "Millions of small businesses in India are refused credit because lenders cannot see them. CreditSetu scores everyday signals and explains every decision. Here is the whole idea in ninety seconds." |
| 0:15–0:25 | Click **Run the 90-second demo**. Step 1: the promise, then the Credit Passport. | Read the caption, then: "The card is a real passport from the API: a range, never one exact number." |
| 0:25–0:45 | Step 2: Asha's Decision Theater, then her reasons. | "Asha sees how the decision was made. She sits right on the policy line, so a person reviews it." |
| 0:45–1:00 | Step 3: the what-if slider moves; her dot moves on the people map. | "Nothing is saved: it re-scores her inputs. Similar applicants, not a risk score." |
| 1:00–1:10 | Step 4: the passport code is checked. | "Anyone can verify the decision against the tamper-evident ledger." |
| 1:10–1:20 | Step 5: the officer's live board. | "Officers see decisions as they happen and what is waiting too long." |
| 1:20–1:30 | Step 6: Asha's case; the override dialog opens with a reason. | "A person decides, with a reason that goes into the ledger." |
| 1:30–1:40 | Step 7: the fairness lab replays the frozen rule. | "Four synthetic worlds with a known answer. The audit flags the biased ones and stays quiet on the fair ones." |
| 1:40–1:45 | Step 8: the closing card. | "Explained, honest about uncertainty, checked for fairness." |
| 1:45–2:00 | Click **Explore on your own**; open the avatar menu → **Open on your phone**. Hold on the QR code. | "Try it yourself: scan the code. Everything you saw is synthetic data, and every number came from the API." |

## Checks before you publish

* The "Demo: synthetic data" strip is visible in every shot.
* No caption shows a single exact probability for Asha; the passport shows a range.
* If the API was asleep and the **Offline demo data** badge appeared, say so or re-record.
