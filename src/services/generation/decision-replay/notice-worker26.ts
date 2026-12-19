import { localNoticeStore26 } from '@/infra/generation/decision-replay/notice-store26';
import { freezeNotice26, runOutbox26, type OutboxPort26 } from './outbox26';

/** Synthetic replay worker. Storage owns the transaction and the worker owns the decision. */
export function localNoticeWorker26(...args: Parameters<typeof localNoticeStore26>) {
  const { locked } = localNoticeStore26(...args);
  async function freeze() {
    return locked<string|null>(async ({ready,notice,now})=>{
      const current=freezeNotice26(ready,now);
      if (!current || (notice && (notice.key!==current.key || notice.manifest!==current.manifest ||
          notice.payload!==current.payload))) return {value:null,save:null};
      return {value:current.key,save:notice ? null : current};
    });
  }
  /** The stub below must be local. A real network effect cannot be protected
   * by this lock. Production needs a durable grant and asynchronous receipt. */
  async function run(key:string, dispatch:OutboxPort26['dispatch']) {
    const port:OutboxPort26={
      kind:'local-stub',dispatch,
      transact:(k,work)=>locked(async snapshot=>{
        const notice=snapshot.notice;
        if (!notice || k!==notice.key || k!==key) throw Error('STALE_NOTICE_KEY');
        const change=await work({...snapshot,notice});
        if (change.next && (change.next.key!==k || change.next.manifest!==notice.manifest ||
            change.next.payload!==notice.payload)) throw Error('UNEXPECTED_NOTICE_REBIND');
        return {value:change,save:change.next};
      }),
    };
    return runOutbox26(port,key);
  }
  return {freeze,run};
}
