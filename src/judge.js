// External judge adapter. Yoho never executes untrusted source in the web process.
// The configured judge must be a trusted, isolated service backed by go-judge/HydroJudge.

export const VERDICTS = [
  'accepted', 'wrong_answer', 'partial', 'time_limit_exceeded',
  'memory_limit_exceeded', 'runtime_error', 'compile_error', 'system_error',
];

export function judgeConfigured(settings) {
  return !!settings?.judge?.url;
}

export async function requestJudge(settings, { submission, problem, packagePath, fs, stdio = false, timeoutMs = 120000 }) {
  if (!judgeConfigured(settings)) throw new Error('503: 尚未配置评测服务（YOHO_JUDGE_URL）');
  const url = new URL(settings.judge.url);
  const local = ['127.0.0.1', 'localhost', '::1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('503: 评测服务地址必须是 HTTPS（本机回环可用 HTTP）');
  }
  const headers = { 'Content-Type': 'application/json' };
  if (settings.judge.token) headers.Authorization = 'Bearer ' + settings.judge.token;
  let packageBase64 = null;
  if (packagePath) packageBase64 = fs.readFileSync(packagePath).toString('base64');
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        submissionId: submission.id,
        language: submission.language,
        code: submission.code,
        pid: problem.pid,
        packageBase64,
        ioMode: stdio ? 'stdio' : 'default',
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error('502: 评测服务不可达：' + (error?.name === 'TimeoutError' ? '请求超时' : '网络错误'));
  }
  if (!response.ok) throw new Error(`502: 评测服务返回 ${response.status}`);
  const data = await response.json();
  if (!VERDICTS.includes(data.verdict)) throw new Error('502: 评测服务返回了未知 verdict');
  const score = Math.max(0, Math.min(100, Number(data.score ?? (data.verdict === 'accepted' ? 100 : 0))));
  return { verdict: data.verdict, score, cases: Array.isArray(data.cases) ? data.cases.slice(0, 2000) : [], message: String(data.message ?? '').slice(0, 4000) };
}
