// Prisma's PostgreSQL prepared statements allow 32,767 bound parameters.
// Leave space for the rest of the query when passing one parameter per value.
const BIND_LIST_BATCH_SIZE = 10_000;

export function* bindListBatches(values: Iterable<string>): Generator<string[]> {
  let batch: string[] = [];
  for (const value of values) {
    batch.push(value);
    if (batch.length === BIND_LIST_BATCH_SIZE) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length) yield batch;
}
