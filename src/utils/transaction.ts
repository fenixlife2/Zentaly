export function withRollbackSnapshot<TState, TResult>(
  state: TState,
  restore: (snapshot: TState) => void,
  operation: () => TResult,
): TResult {
  const snapshot = structuredClone(state);
  try {
    return operation();
  } catch (error) {
    restore(snapshot);
    throw error;
  }
}
