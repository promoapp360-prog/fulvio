import assert from "node:assert/strict";
import { test } from "node:test";
import { boardingFitsCapacity, boardingSettlement } from "../shared/boarding-settlement";

test("pensione: totale, extra e residuo sono calcolati una volta", () => {
  assert.deepEqual(boardingSettlement(12_000, 2_000, [{ priceCents: 1_500 }, { priceCents: 500 }], 3_000), {
    extrasCents: 2_000, totalCents: 14_000, dueCents: 12_000, remainingCents: 9_000,
  });
});

test("pensione: rimborsi riducono il pagato e l'incasso non supera il residuo", () => {
  assert.deepEqual(boardingSettlement(10_000, 3_000, [], 7_000), {
    extrasCents: 0, totalCents: 10_000, dueCents: 7_000, remainingCents: 0,
  });
  assert.throws(() => boardingSettlement(10_000, 3_000, [], 7_001), /supera il residuo/);
});

test("pensione: importi non interi o negativi non sono accettati", () => {
  assert.throws(() => boardingSettlement(100, 0, [{ priceCents: -1 }], 0), /interi non negativi/);
  assert.throws(() => boardingSettlement(100, 0, [], 0.5), /interi non negativi/);
});

test("pensione: la capienza considera le sovrapposizioni effettive, non il numero totale di soggiorni", () => {
  assert.equal(boardingFitsCapacity([{ startAt: 0, endAt: 4 }, { startAt: 6, endAt: 10 }], { startAt: 4, endAt: 6 }, 1), true);
  assert.equal(boardingFitsCapacity([{ startAt: 5, endAt: 15 }], { startAt: 10, endAt: 20 }, 1), false);
  assert.equal(boardingFitsCapacity([{ startAt: 5, endAt: 12 }, { startAt: 6, endAt: 15 }], { startAt: 10, endAt: 20 }, 2), false);
  assert.equal(boardingFitsCapacity([], { startAt: 10, endAt: 20 }, 0), false);
});
