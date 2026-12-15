let assetReadTail: Promise<void> = Promise.resolve();

/** Queue an image burst in this runtime instead of opening a connection per request. */
export function withAssetDatabaseRead<T>(read: () => Promise<T>): Promise<T> {
  const result = assetReadTail.then(read);
  const release = () => undefined;
  assetReadTail = result.then(release, release);
  return result;
}
