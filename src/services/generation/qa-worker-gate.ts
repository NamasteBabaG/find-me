import { QA_WIZARD_MOCK_SCHEMA } from '@/domain/generation/qa-wizard-mock';
import { qaTrialOperatorsConfigured } from '@/domain/generation/qa-generation-watch';
import { IMAGE26 } from '@/domain/generation/planner/image26';
import { env } from '@/lib/env';
import { qaAccessConfig, qaAccessConfigured, qaCronAllowed } from '@/lib/qa-access';
import { jobCronAuthorized } from './worker-dispatch';
import type { QaWorkerScope } from './qa-worker-lease';

const origin = 'https://qa.findmeworlds.com';
export type WorkerCommand = QaWorkerScope & { action: 'preflight' | 'run' };

/** Shared deployment contract. The web app can check compatibility with an
 * active lease without access to the worker's standalone opt-in credential. */
export function qaWorkerDeployment(mode: QaWorkerScope['mode'], pausedAllowed = false): QaWorkerScope | null {
  try {
    const settings = env(), access = qaAccessConfig(), commit = settings.APP_COMMIT;
    const database = new URL(settings.DATABASE_URL);
    const simulation = mode === 'simulation';
    if (settings.APP_ENV !== 'qa' || settings.APP_URL !== origin || !access.secure || !access.enabled ||
        !qaAccessConfigured(access) || !access.cronSecret.trim() || access.cronSecret !== settings.CRON_SECRET ||
        !commit || !/^[a-f0-9]{40}$/.test(commit) ||
        !['postgres:', 'postgresql:'].includes(database.protocol) || !database.hostname ||
        database.searchParams.getAll('schema').join(',') !== (simulation ? QA_WIZARD_MOCK_SCHEMA : 'qa') ||
        settings.STORAGE_PROVIDER !== 'db' || settings.PAYMENT_PROVIDER !== 'mock' ||
        (settings.GENERATION_ENABLED !== 'on' && !(pausedAllowed && settings.GENERATION_ENABLED === 'off')) ||
        settings.QA_DELIVER_WITH_PROBLEMS !== 'false' ||
        process.env.QA_BOARD_CONDITIONED_WIZARD === 'true') return null;
    if (simulation) {
      if (settings.QA_WIZARD_MOCK !== 'on' || settings.GENERATION_PROVIDER !== 'mock' ||
          settings.EMAIL_PROVIDER !== 'console' || settings.QA_IMAGE26_TRIAL || settings.QA_IMAGE26_SYNTHETIC_SHA256) return null;
    } else {
      const sources = settings.QA_IMAGE26_SYNTHETIC_SHA256;
      if (settings.QA_WIZARD_MOCK !== 'off' || settings.GENERATION_PROVIDER !== 'openai' ||
          settings.EMAIL_PROVIDER !== 'resend' || !settings.OPENAI_API_KEY?.trim() || !settings.RESEND_API_KEY?.trim() ||
          !settings.ANTHROPIC_API_KEY?.trim() || !settings.EMAIL_FROM?.trim() || /@example\.(?:com|org|net)\b/i.test(settings.EMAIL_FROM) ||
          !settings.QA_TESTER_EMAILS.trim() || !Number.isInteger(settings.GENERATION_DAILY_CENTS) ||
          settings.GENERATION_DAILY_CENTS < 1 || settings.GENERATION_DAILY_CENTS > 1800 ||
          settings.QA_AUTO_APPROVE !== 'false' || settings.LOCAL_PATCH_IDENTITY_SOURCE !== 'face-crop-v1' ||
          settings.LOCAL_PATCH_PAINTER !== 'sunburst-v1' || settings.GENERATION_QUALITY !== 'medium' ||
          settings.GENERATION_MODEL !== IMAGE26 || settings.LOCAL_PATCH_PROMPT_RELEASE !== 'v19' ||
          settings.LOCAL_PATCH_VISUAL_REVIEW !== 'dual-high-v3' || settings.LOCAL_PATCH_LEAN !== 'lean-v1' ||
          settings.KINGDOM_GENERATION_RELEASE !== 'v8' || settings.SEARCH_LEVEL_CHOICE !== 'on' ||
          (settings.DETECTIVES_WINDOW_RELEASE !== 'v1' && settings.DETECTIVES_WINDOW_RELEASE !== 'v2' &&
            settings.DETECTIVES_WINDOW_RELEASE !== 'v3') ||
          !settings.QA_IMAGE26_TRIAL || !/^[a-z0-9]{16,48}$/.test(settings.QA_IMAGE26_TRIAL) ||
          !sources || !/^[a-f0-9]{64}(,[a-f0-9]{64}){0,2}$/.test(sources) ||
          settings.DATABASE_URL !== process.env.DATABASE_URL) return null;
    }
    return { mode, commit };
  } catch { return null; }
}

/** Check the separately injected scheduler credential at the existing QA and
 * job gates. These Request values never leave this process. No database import. */
export async function qaWorkerCommand(args: readonly string[]): Promise<WorkerCommand | null> {
  const mode = process.env.FINDME_QA_WORKER;
  const token = process.env.FINDME_QA_WORKER_TOKEN;
  if (args.length !== 1 || !['--run', '--preflight'].includes(args[0]!) ||
      (mode !== 'simulation' && mode !== 'authorized-qa') || !token || token.trim() !== token) return null;
  try {
    const deployment = qaWorkerDeployment(mode, args[0] === '--preflight');
    if (!deployment) return null;
    if (mode === 'authorized-qa' && args[0] === '--preflight' && !qaTrialOperatorsConfigured(env().ALERT_EMAILS)) return null;
    const access = qaAccessConfig();
    for (const route of ['tick', 'worker', 'maintenance']) {
      const request = new Request(origin + '/api/jobs/' + route, {
        method: 'POST', headers: { authorization: 'Bearer ' + token },
      });
      if (!await qaCronAllowed(request, access) || !jobCronAuthorized(request)) return null;
    }
    return { action: args[0] === '--run' ? 'run' : 'preflight', ...deployment };
  } catch { return null; }
}
