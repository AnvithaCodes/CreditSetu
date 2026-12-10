import type { FixtureDoc } from "./offline";

interface RawClause {
  id: string;
  label: string;
  text: string;
  effective?: string | null;
  page?: number | null;
}

interface RawLegalDoc {
  id: string;
  title: string;
  authority: string;
  published: string;
  end?: string | null;
  status: string;
  url: string;
  sha256: string;
  scope?: string | null;
  series?: string | null;
  clauses: RawClause[];
}

interface AskBody {
  question?: string;
  as_of?: string;
  authority?: string | null;
  document?: string | null;
}

const STOP_WORDS = new Set([
  "a", "an", "and", "applies", "apply", "are", "as", "at", "be", "by", "can", "do", "does",
  "for", "from", "how", "in", "is", "it", "must", "of", "on", "or", "shall", "should",
  "that", "the", "to", "under", "what", "when", "where", "which", "who", "with",
]);

const TOPIC_TERMS: Record<string, string[]> = {
  "Cooling-off period": ["cooling-off", "exit", "principal", "proportionate apr"],
  "Explicit consent": ["explicit consent", "consent", "specific data", "revoke", "withdraw"],
  "Key Facts Statement": ["key fact statement", "kfs", "apr", "all-inclusive"],
  "Data privacy & storage": ["data", "storage", "breach", "biometric", "third party", "india"],
  "Grievance redressal": ["grievance", "nodal officer", "ombudsman", "complaint"],
  "AI & model governance": ["algorithm", "model", "fairness", "bias", "explainability", "ai"],
};

let corpusPromise: Promise<RawLegalDoc[]> | null = null;

async function loadCorpus(): Promise<RawLegalDoc[]> {
  if (!corpusPromise) {
    corpusPromise = fetch("/demo/legal-corpus.json")
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status));
        return res.json() as Promise<RawLegalDoc[]>;
      })
      .catch((err) => {
        corpusPromise = null;
        throw err;
      });
  }
  return corpusPromise;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
}

function firstSentence(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const match = clean.match(/^.{20,240}?[.!?](?=\s|$)/);
  return match ? match[0] : clean.slice(0, 220);
}

export async function answerLegalQuestion(doc: FixtureDoc, rawBody: string | null): Promise<unknown> {
  let req: AskBody = {};
  try {
    req = JSON.parse(rawBody ?? "{}") as AskBody;
  } catch {
    req = {};
  }
  const question = (req.question ?? "").trim();
  const asOf = req.as_of && /^\d{4}-\d{2}-\d{2}$/.test(req.as_of) ? req.as_of : new Date().toISOString().slice(0, 10);
  const authority = req.authority || null;
  const documentId = req.document || null;

  const docs = await loadCorpus();
  const docMeta = new Map<string, Partial<RawLegalDoc>>();
  const listed = doc.responses["GET /api/platform/legal/chat/documents"];
  if (Array.isArray(listed)) {
    for (const item of listed as RawLegalDoc[]) {
      if (item && typeof item.id === "string") docMeta.set(item.id, item);
    }
  }

  const terms = tokenize(question);
  const qLower = question.toLowerCase();

  type Ranked = { score: number; clause: RawClause & Omit<RawLegalDoc, "clauses"> };
  const ranked: Ranked[] = [];
  let eligibleCount = 0;

  for (const source of docs) {
    const meta = docMeta.get(source.id);
    const merged: Omit<RawLegalDoc, "clauses"> = {
      id: source.id,
      title: meta?.title ?? source.title,
      authority: meta?.authority ?? source.authority,
      published: meta?.published ?? source.published,
      end: meta?.end ?? source.end ?? null,
      status: meta?.status ?? source.status,
      url: meta?.url ?? source.url,
      sha256: meta?.sha256 ?? source.sha256,
      scope: meta?.scope ?? source.scope ?? null,
      series: meta?.series ?? source.series ?? null,
    };
    if (authority && merged.authority !== authority) continue;
    if (documentId && merged.id !== documentId) continue;
    if (merged.published > asOf) continue;
    if (merged.end && asOf >= merged.end) continue;

    for (const clause of source.clauses) {
      if (clause.effective && clause.effective > asOf) continue;
      eligibleCount += 1;
      const labelLower = clause.label.toLowerCase();
      const textLower = clause.text.toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (labelLower.includes(term)) score += 6;
        if (textLower.includes(term)) score += 2;
      }
      if (qLower.includes("cooling") && (labelLower.includes("cooling") || textLower.includes("cooling-off"))) score += 14;
      if (qLower.includes("key facts") && (textLower.includes("key fact statement") || textLower.includes("kfs"))) score += 14;
      if (qLower.includes("explicit consent") && (textLower.includes("explicit consent") || labelLower.includes("consent"))) score += 10;
      if (score > 0) {
        ranked.push({
          score,
          clause: { ...merged, ...clause, id: clause.id },
        });
      }
    }
  }

  ranked.sort((a, b) => b.score - a.score);
  const evidence = ranked.slice(0, 5).map((r) => r.clause);

  const nodes: Array<{ id: string; label: string; type: string }> = evidence.map((c) => ({
    id: c.id,
    label: c.label,
    type: "clause",
  }));
  const edges: Array<{ source: string; target: string; relation: string; evidence: string }> = [];

  for (const [topic, topicWords] of Object.entries(TOPIC_TERMS)) {
    const hits = evidence
      .map((c) => ({ id: c.id, term: topicWords.find((w) => c.text.toLowerCase().includes(w)) }))
      .filter((h): h is { id: string; term: string } => Boolean(h.term));
    if (hits.length === 0) continue;
    const topicId = `topic:${topic}`;
    nodes.push({ id: topicId, label: topic, type: "topic" });
    for (const hit of hits) {
      edges.push({ source: hit.id, target: topicId, relation: "topic match", evidence: hit.term });
    }
  }

  const statements = evidence.slice(0, 2).map((c) => {
    const quote = firstSentence(c.text);
    return {
      sentence: `${c.label}: ${quote}`,
      citation: c.id,
      quote,
    };
  });

  const authorities = [...new Set(evidence.map((c) => c.authority))];
  const coverage = evidence.length
    ? `Offline demo corpus (${authorities.join(", ")}) as of ${asOf}. Matched ${evidence.length} official passages from ${eligibleCount} eligible clauses.`
    : `No eligible official passages matched this query as of ${asOf}. Try clearing the date or authority filters.`;

  return {
    conversation_id: null,
    question,
    answer: {
      mode: evidence.length ? "evidence" : "no-evidence",
      evidence,
      graph: { nodes, edges },
      as_of: asOf,
      coverage,
      trace: [
        { stage: "Offline corpus filter", detail: `${eligibleCount} clauses eligible as of ${asOf}${authority ? ` (${authority})` : ""}.` },
        { stage: "Clause & heading ranking", detail: `${evidence.length} top passages selected from bundled official texts.` },
      ],
      statements,
      provider_status: "not_requested",
    },
  };
}
