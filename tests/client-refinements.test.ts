import test from "node:test";
import assert from "node:assert/strict";
import { appointmentRequestSchema, appointmentCareNotes, CARE_REQUESTS } from "../shared/customer-booking";

const request = { dogId: 1, serviceIds: [1], date: "2026-12-10", time: "11:30", coatSheddingToday: true,
  coatKnotsToday: false, requestKey: "cc46b01d-80f7-49b2-b1c3-f6ca731c2d61" };

test("Le informazioni aggiuntive sono facoltative e non creano servizi né nuovi consensi", () => {
  const parsed = appointmentRequestSchema.parse(request);
  assert.equal(appointmentCareNotes(parsed), "");
  assert.deepEqual(parsed.careRequests, []);
  assert.equal(parsed.parasites, "non_noto");
  assert.equal("privacy" in parsed, false);
  assert.deepEqual(parsed.serviceIds, [1]);
});

test("Le richieste particolari e l’intensità di muta restano leggibili nelle note amministrative", () => {
  const parsed = appointmentRequestSchema.parse({ ...request, notes: "Porto il prodotto del veterinario.",
    sheddingLevel: 8, careRequests: [...CARE_REQUESTS], parasites: "zecche" });
  assert.equal(appointmentCareNotes(parsed), [
    "Porto il prodotto del veterinario.", "Perdita pelo riferita: 8/10",
    `Richieste particolari da valutare: ${CARE_REQUESTS.join("; ")}`, "Parassiti: Zecche",
  ].join("\n"));
  assert.deepEqual(parsed.serviceIds, [1], "Nessuna aggiunta automatica di prestazioni a pagamento");
});

test("Scala di perdita pelo, parassiti e trattamenti sono controllati anche lato server", () => {
  for (const extra of [{ sheddingLevel: 0 }, { sheddingLevel: 11 }, { sheddingLevel: 1.5 },
    { careRequests: ["Servizio inesistente"] }, { parasites: "valore inventato" }]) {
    assert.equal(appointmentRequestSchema.safeParse({ ...request, ...extra }).success, false);
  }
  assert.equal(appointmentRequestSchema.safeParse({ ...request, sheddingLevel: 1 }).success, true);
  assert.equal(appointmentRequestSchema.safeParse({ ...request, sheddingLevel: 10 }).success, true);
});
