import { z } from "zod";

/**
 * Richieste particolari che il cliente può indicare nella richiesta di prenotazione
 * (es. rimozione sottopelo, shampoo per dermatiti, parassiti). L'elenco è modificabile dal gestionale
 * (Prestazioni e listino → Richieste particolari) senza toccare il codice.
 */
export const specialRequestKinds = ["nessuna", "scala", "scelte"] as const;
export type SpecialRequestKind = (typeof specialRequestKinds)[number];

export const specialRequestConfigSchema = z.object({
  key: z.string().trim().min(1).max(40).regex(/^[a-z0-9-]+$/, "Codice: solo lettere minuscole, numeri e trattini"),
  label: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(""),
  kind: z.enum(specialRequestKinds).default("nessuna"),
  question: z.string().trim().max(160).default(""),
  choices: z.array(z.string().trim().min(1).max(60)).max(12).default([]),
  active: z.boolean().default(true),
}).superRefine((value, ctx) => {
  if (value.kind !== "nessuna" && !value.question) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["question"], message: `Scrivi la domanda per "${value.label}"` });
  if (value.kind === "scelte" && value.choices.length < 2) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["choices"], message: `Indica almeno due scelte per "${value.label}"` });
});
export type SpecialRequestConfig = z.infer<typeof specialRequestConfigSchema>;

export const specialRequestsConfigSchema = z.array(specialRequestConfigSchema).max(30).superRefine((list, ctx) => {
  const keys = new Set<string>();
  for (const item of list) {
    if (keys.has(item.key)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Codice ripetuto: ${item.key}` });
    keys.add(item.key);
  }
});

export const DEFAULT_SPECIAL_REQUESTS: SpecialRequestConfig[] = [
  { key: "sottopelo-muta", label: "Rimozione sottopelo e scrub muta", description: "Per i cani che stanno perdendo molto pelo.", kind: "scala",
    question: "Da 1 a 10, quanto perde pelo ultimamente?", choices: [], active: true },
  { key: "shampoo-dermatiti", label: "Shampoo per dermatiti", description: "Shampoo specifico per pelle sensibile o dermatiti.", kind: "nessuna", question: "", choices: [], active: true },
  { key: "nodi-feltri", label: "Rimozione nodi/feltri", description: "Snodatura del mantello.", kind: "nessuna", question: "", choices: [], active: true },
  { key: "parassiti", label: "Cane con parassiti vivi sul corpo", description: "Ci serve saperlo prima per organizzare la postazione.", kind: "scelte",
    question: "Quali parassiti hai notato?", choices: ["Pulci", "Pidocchi", "Zecche"], active: true },
];

/** Risposta inviata dal cliente: la chiave della richiesta e, se prevista, la risposta alla domanda. */
export const specialRequestAnswerSchema = z.object({
  key: z.string().trim().min(1).max(40),
  scale: z.number().int().min(1).max(10).nullable().optional(),
  choices: z.array(z.string().trim().min(1).max(60)).max(12).optional(),
});
export type SpecialRequestAnswer = z.infer<typeof specialRequestAnswerSchema>;

/** Voce salvata sull'appuntamento: autosufficiente, resta leggibile anche se in futuro la configurazione cambia. */
export type SpecialRequestRecord = { key: string; label: string; question?: string; answer?: string };

/** Valida le risposte contro la configurazione attiva e le trasforma nelle voci da salvare. */
export function normalizeSpecialRequests(config: SpecialRequestConfig[], answers: SpecialRequestAnswer[] = []): SpecialRequestRecord[] {
  const active = new Map(config.filter((item) => item.active).map((item) => [item.key, item]));
  const seen = new Set<string>();
  const out: SpecialRequestRecord[] = [];
  for (const answer of answers) {
    const item = active.get(answer.key);
    if (!item) throw new Error("Una delle richieste particolari non è più disponibile: ricarica la pagina.");
    if (seen.has(item.key)) continue;
    seen.add(item.key);
    if (item.kind === "scala") {
      if (answer.scale == null) throw new Error(`Rispondi alla domanda: ${item.question}`);
      out.push({ key: item.key, label: item.label, question: item.question, answer: `${answer.scale}/10` });
    } else if (item.kind === "scelte") {
      const picked = [...new Set(answer.choices || [])].filter((choice) => item.choices.includes(choice));
      if (!picked.length) throw new Error(`Rispondi alla domanda: ${item.question}`);
      out.push({ key: item.key, label: item.label, question: item.question, answer: picked.join(", ") });
    } else out.push({ key: item.key, label: item.label });
  }
  return out;
}

export const formatSpecialRequest = (item: SpecialRequestRecord) => item.answer ? `${item.label} (${item.question ? `${item.question} ` : ""}${item.answer})` : item.label;
