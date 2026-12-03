import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SPECIAL_REQUESTS, normalizeSpecialRequests, specialRequestsConfigSchema, formatSpecialRequest } from "../shared/special-requests";
import { appointmentRequestSchema, bookingServiceIds } from "../shared/customer-booking";

test("le richieste particolari predefinite sono una configurazione valida", () => {
  assert.equal(specialRequestsConfigSchema.safeParse(DEFAULT_SPECIAL_REQUESTS).success, true);
});

test("scala 1-10 e scelte multiple vengono salvate in forma leggibile", () => {
  const saved = normalizeSpecialRequests(DEFAULT_SPECIAL_REQUESTS, [
    { key: "sottopelo-muta", scale: 8 },
    { key: "parassiti", choices: ["Pulci", "Zecche", "Inventato"] },
    { key: "shampoo-dermatiti" },
  ]);
  assert.deepEqual(saved.map((item) => item.answer ?? null), ["8/10", "Pulci, Zecche", null]);
  assert.match(formatSpecialRequest(saved[0]), /Rimozione sottopelo e scrub muta .*8\/10/);
});

test("senza risposta alla domanda obbligatoria la richiesta è rifiutata", () => {
  assert.throws(() => normalizeSpecialRequests(DEFAULT_SPECIAL_REQUESTS, [{ key: "sottopelo-muta" }]), /Rispondi/);
  assert.throws(() => normalizeSpecialRequests(DEFAULT_SPECIAL_REQUESTS, [{ key: "parassiti", choices: [] }]), /Rispondi/);
});

test("le voci disattivate o sconosciute non sono accettate", () => {
  const config = DEFAULT_SPECIAL_REQUESTS.map((item) => item.key === "nodi-feltri" ? { ...item, active: false } : item);
  assert.throws(() => normalizeSpecialRequests(config, [{ key: "nodi-feltri" }]), /non è più disponibile/);
  assert.throws(() => normalizeSpecialRequests(config, [{ key: "non-esiste" }]), /non è più disponibile/);
});

test("una domanda con scelte ne richiede almeno due", () => {
  const result = specialRequestsConfigSchema.safeParse([{ key: "x", label: "Prova", kind: "scelte", question: "Quale?", choices: ["A"] }]);
  assert.equal(result.success, false);
});

test("la richiesta di prenotazione accetta l'elenco, vuoto per impostazione predefinita", () => {
  const base = { dogId: 1, serviceIds: [1], date: "2099-01-01", time: "10:00", coatSheddingToday: false, coatKnotsToday: false, requestKey: crypto.randomUUID() };
  assert.deepEqual(appointmentRequestSchema.parse(base).specialRequests, []);
  assert.equal(appointmentRequestSchema.parse({ ...base, specialRequests: [{ key: "parassiti", choices: ["Pulci"] }] }).specialRequests.length, 1);
});

test("pelo corto: lo stripping aggiunge il bagno con il codice interno fisso, qualunque sia il nome visibile", () => {
  const catalog = [
    { id: 1, name: "Stripping + bagno", slug: "stripping-naturale" },
    { id: 2, name: "Bagno cani — pelo corto", slug: "fnt-2025-bagno-pelo-raso" },
    { id: 3, name: "Bagno cani — pelo lungo", slug: "fnt-2025-bagno-pelo-lungo" },
  ];
  assert.deepEqual(bookingServiceIds([1], catalog, "corto"), [1, 2]);
  assert.deepEqual(bookingServiceIds([1], catalog, "lungo"), [1, 3]);
});
