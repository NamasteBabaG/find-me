import { expect, it, vi } from 'vitest';
import { generationAdmissionTimeout, selectWithPoolRetry } from '../generation-admission';

it('retries an unavailable pool once, then dispatches each of three selected games once', async () => {
  const unavailable = { code: 'P2024' };
  const read = vi.fn<() => Promise<string[]>>().mockRejectedValueOnce(unavailable).mockResolvedValue(['B','C','D']);
  const dispatch = vi.fn();
  for (const game of await selectWithPoolRetry(read, Date.now()+30_000)) dispatch(game);
  expect(read).toHaveBeenCalledTimes(2);
  expect(dispatch.mock.calls.flat()).toEqual(['B','C','D']);
  expect(generationAdmissionTimeout({code:'P2028',meta:{error:'Unable to start a transaction in the given time.'}})).toBe(true);
  expect(generationAdmissionTimeout({code:'P2028',message:'Transaction already closed'})).toBe(false);
  const failed = vi.fn().mockRejectedValue(unavailable);
  await expect(selectWithPoolRetry(failed, Date.now()+100)).rejects.toBe(unavailable);
  expect(failed).toHaveBeenCalledTimes(1);
  await expect(selectWithPoolRetry(failed, Date.now()+30_000)).rejects.toBe(unavailable);
  expect(failed).toHaveBeenCalledTimes(3);
});
