import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const economyUi = readFileSync(new URL("../client/src/pages/admin/Economy.tsx", import.meta.url), "utf8");

test("Gestione economica: moduli a colonna su telefono e griglia responsive su schermi ampi", () => {
  assert.match(economyUi, /grid gap-3 sm:grid-cols-2/);
  assert.match(economyUi, /lg:grid-cols-4/);
  assert.match(economyUi, /grid gap-3 sm:grid-cols-2 lg:grid-cols-3/);
});

test("Gestione economica: tabelle scorrono nel proprio contenitore e azioni hanno target da 44px", () => {
  assert.match(economyUi, /overflow-x-auto rounded-2xl/);
  assert.match(economyUi, /min-h-11/);
  assert.doesNotMatch(economyUi, /min-h-10/);
});
