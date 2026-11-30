export function boardingSettlement(
  baseCents: number,
  paidCents: number,
  extras: Array<{ priceCents: number }>,
  amountCents: number,
) {
  const amounts = [baseCents, paidCents, amountCents, ...extras.map((extra) => extra.priceCents)];
  if (amounts.some((amount) => !Number.isSafeInteger(amount) || amount < 0)) throw new Error("Gli importi devono essere valori interi non negativi.");
  const extrasCents = extras.reduce((sum, extra) => sum + extra.priceCents, 0);
  const totalCents = baseCents + extrasCents;
  const dueCents = Math.max(0, totalCents - paidCents);
  if (amountCents > dueCents) throw new Error("L’incasso supera il residuo dovuto.");
  return { extrasCents, totalCents, dueCents, remainingCents: dueCents - amountCents };
}

export function boardingFitsCapacity(
  existing: Array<{ startAt: number; endAt: number }>,
  candidate: { startAt: number; endAt: number },
  capacity: number,
) {
  if (!Number.isInteger(capacity) || capacity < 0 || candidate.endAt <= candidate.startAt) return false;
  const events = [{ at: candidate.startAt, delta: 1 }, { at: candidate.endAt, delta: -1 }];
  for (const interval of existing) {
    if (!Number.isFinite(interval.startAt) || !Number.isFinite(interval.endAt) || interval.endAt <= interval.startAt) continue;
    if (interval.startAt < candidate.endAt && interval.endAt > candidate.startAt) {
      events.push({ at: interval.startAt, delta: 1 }, { at: interval.endAt, delta: -1 });
    }
  }
  events.sort((a, b) => a.at - b.at || a.delta - b.delta);
  let occupied = 0;
  for (const event of events) {
    occupied += event.delta;
    if (occupied > capacity) return false;
  }
  return true;
}
