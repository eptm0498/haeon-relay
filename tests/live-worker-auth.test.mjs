import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as crypto from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';

function compile(path, env, modules) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(js, {
    exports, Buffer, Response, process: { env },
    require(name) { assert.ok(modules[name], name); return modules[name]; },
  });
  return exports;
}

for (const route of ['worker', 'reply-worker', 'image-worker', 'session-worker']) {
  test(route + ' accepts only the active LIVE worker secret before running jobs', async () => {
    const env = {};
    const auth = compile('../lib/dokyeong/auth.ts', env, { 'node:crypto': crypto });
    let calls = 0;
    const job = async () => { calls++; return { sent: 0, completed: 0 }; };
    const { POST } = compile('../app/api/dokyeong/' + route + '/route.ts', env, {
      '@/lib/dokyeong/auth': auth,
      '@/lib/dokyeong/companion': { runCompanionWorker: job },
      '@/lib/dokyeong/jiwoo-proactive': { runJiwooProactive: job },
      '@/lib/dokyeong/image-jobs': { runImageJob: job },
      '@/lib/dokyeong/message-session-worker': { runMessageSessionWorker: job },
      '@/lib/dokyeong/reply-jobs': { runReplyWorker: job },
      '@/lib/dokyeong/missed-call-followup': { sendMissedCallFollowups: job },
      '@/lib/dokyeong/group-media': { runGroupMediaWorker: job },
      '@/lib/dokyeong/group-worker': { runGroupWorker: job },
    });
    async function check(token, status) {
      const before = calls;
      const headers = token ? { authorization: 'Bearer ' + token } : {};
      const response = await POST(new Request('https://example.invalid', { method: 'POST', headers }));
      assert.equal(response.status, status);
      if (status === 401) assert.equal(calls, before);
      else assert.ok(calls > before);
    }
    await check(undefined, 401);
    await check('legacy', 401);
    env.LIVE_WORKER_SECRET = 'legacy';
    await check('legacy', 401);
    env.LIVE_PROJECT_WORKER_SECRET = 'unique';
    await check('legacy', 401);
    await check('éééééé', 401);
    await check(undefined, 401);
    await check('unique', 200);
    delete env.LIVE_WORKER_SECRET;
    await check('unique', 200);
    env.LIVE_WORKER_SECRET = 'legacy';
    env.LIVE_PROJECT_WORKER_SECRET = '';
    await check('legacy', 401);
  });
}
