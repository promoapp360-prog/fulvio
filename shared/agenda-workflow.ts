export type SequentialWorkStep<T = Record<string, unknown>> = T & { durationMin: number };

/** Deriva le fasi consecutive di un singolo appuntamento senza sovrapposizioni. */
export function sequenceWorkSteps<T extends SequentialWorkStep>(
  startAt: Date,
  steps: T[],
  maxTotalMin = 600,
) {
  if (!steps.length || steps.length > 20) throw new Error("Inserisci da una a venti fasi.");
  let cursor = new Date(startAt);
  const result = steps.map((step, index) => {
    if (!Number.isInteger(step.durationMin) || step.durationMin < 5 || step.durationMin > 600) throw new Error(`Durata non valida nella fase ${index + 1}.`);
    const phaseStart = cursor;
    const phaseEnd = new Date(phaseStart.getTime() + step.durationMin * 60_000);
    cursor = phaseEnd;
    return { ...step, sortOrder: index, startAt: phaseStart, endAt: phaseEnd };
  });
  if ((cursor.getTime() - startAt.getTime()) / 60_000 > maxTotalMin) throw new Error("La durata complessiva supera il limite consentito.");
  return result;
}

/** Trova una sequenza valida anche quando nessun operatore esegue tutte le prestazioni. */
export function assignSequentialOperators<T extends SequentialWorkStep>(
  startAt: Date,
  steps: T[],
  candidatesByStep: number[][],
  canFit: (operatorId: number, startAt: Date, durationMin: number) => boolean,
): Array<{ operatorId: number; startAt: Date; endAt: Date }> | null {
  const search = (index: number, cursor: Date, assigned: Array<{ operatorId: number; startAt: Date; endAt: Date }>): Array<{ operatorId: number; startAt: Date; endAt: Date }> | null => {
    if (index === steps.length) return assigned;
    const step = steps[index];
    for (const operatorId of [...(candidatesByStep[index] || [])].sort((a, b) => a - b)) {
      if (!canFit(operatorId, cursor, step.durationMin)) continue;
      const endAt = new Date(cursor.getTime() + step.durationMin * 60_000);
      const result = search(index + 1, endAt, [...assigned, { operatorId, startAt: cursor, endAt }]);
      if (result) return result;
    }
    return null;
  };
  if (steps.length !== candidatesByStep.length || candidatesByStep.some((items) => !items.length)) return null;
  return search(0, startAt, []);
}
