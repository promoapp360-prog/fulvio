import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assignSequentialOperators, sequenceWorkSteps } from "../shared/agenda-workflow";

test("fasi lavorative consecutive: nessun vuoto e durata totale coerente", () => {
  const start = new Date("2026-06-16T07:00:00.000Z");
  const phases = sequenceWorkSteps(start, [
    { serviceId: 1, durationMin: 30 },
    { serviceId: 2, durationMin: 45 },
    { serviceId: 3, durationMin: 15 },
  ]);
  assert.equal(phases.length, 3);
  assert.equal(phases[0].startAt.getTime(), start.getTime());
  assert.equal(phases[0].endAt.getTime(), phases[1].startAt.getTime());
  assert.equal(phases[1].endAt.getTime(), phases[2].startAt.getTime());
  assert.equal(phases[2].endAt.getTime() - start.getTime(), 90 * 60_000);
});

test("fasi lavorative: rifiuta durate non valide e oltre il limite complessivo", () => {
  const start = new Date("2026-06-16T07:00:00.000Z");
  assert.throws(() => sequenceWorkSteps(start, [{ durationMin: 4 }]), /Durata non valida/);
  assert.throws(() => sequenceWorkSteps(start, [{ durationMin: 360 }, { durationMin: 245 }]), /limite consentito/);
});

test("fasi lavorative: accetta una sola prestazione, rifiuta lista vuota", () => {
  const start = new Date("2026-06-16T07:00:00.000Z");
  assert.equal(sequenceWorkSteps(start, [{ durationMin: 60 }]).length, 1);
  assert.throws(() => sequenceWorkSteps(start, []), /da una a venti/);
});

test("assegnazione automatica: combina competenze diverse senza scegliere un operatore comune", () => {
  const start = new Date("2026-06-16T07:00:00.000Z");
  const steps = [{ serviceId: 1, durationMin: 30 }, { serviceId: 2, durationMin: 45 }, { serviceId: 3, durationMin: 15 }];
  const plan = assignSequentialOperators(start, steps, [[2, 1], [2], [1, 2]], (operatorId, at, duration) =>
    operatorId !== 2 || at.getTime() + duration * 60_000 <= start.getTime() + 75 * 60_000);
  assert.deepEqual(plan?.map((phase) => phase.operatorId), [1, 2, 1]);
  assert.equal(plan?.[1].startAt.getTime(), plan?.[0].endAt.getTime());
});

test("assegnazione automatica: restituisce nessuna combinazione se competenze o orari non bastano", () => {
  const start = new Date("2026-06-16T07:00:00.000Z");
  assert.equal(assignSequentialOperators(start, [{ durationMin: 30 }, { durationMin: 45 }], [[1], [2]], () => false), null);
  assert.equal(assignSequentialOperators(start, [{ durationMin: 30 }], [[]], () => true), null);
});

test("migrazioni agenda: aggiungono pianificazione e preservano note quando si rimuove una risorsa", () => {
  const setup = readFileSync(new URL("../migrations/0018_agenda_workflow.sql", import.meta.url), "utf8");
  const preserve = readFileSync(new URL("../migrations/0019_preserve_agenda_entries.sql", import.meta.url), "utf8");
  const cleanup = readFileSync(new URL("../migrations/0020_remove_agenda_entry_cascades.sql", import.meta.url), "utf8");
  assert.match(setup, /CREATE TABLE IF NOT EXISTS appointment_work_steps/);
  assert.match(setup, /CREATE TABLE IF NOT EXISTS agenda_entries/);
  assert.match(setup, /ADD COLUMN IF NOT EXISTS planned_check_in_at/);
  assert.doesNotMatch(setup, /DROP TABLE|TRUNCATE|DELETE FROM/i);
  assert.match(preserve, /ON DELETE SET NULL/i);
  assert.match(cleanup, /agenda_entries_operator_id_fkey/);
  assert.match(cleanup, /agenda_entries_resource_id_fkey/);
});
