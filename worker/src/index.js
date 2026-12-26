import { buildPushPayload } from '@block65/webcrypto-web-push';

const MAX_SCHEDULES = 500;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_FUTURE_MS = 366 * 24 * 60 * 60 * 1000;
const GENERIC_NOTIFICATION = {
  title: '记事本提醒',
  body: '有一条待办提醒，请打开记事本查看。',
};

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin');
  const headers = new Headers({
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  });
  if (origin === env.APP_ORIGIN) headers.set('Access-Control-Allow-Origin', origin);
  return headers;
}

function jsonResponse(request, env, body, status = 200) {
  const headers = corsHeaders(request, env);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(body), { status, headers });
}

function isAllowedOrigin(request, env) {
  const origin = request.headers.get('Origin');
  return !origin || origin === env.APP_ORIGIN;
}

function tokenMatches(request, env) {
  const expected = env.PUSH_API_TOKEN || '';
  const received = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!expected || received.length !== expected.length) return false;
  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) mismatch |= expected.charCodeAt(i) ^ received.charCodeAt(i);
  return mismatch === 0;
}

async function readJson(request) {
  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > MAX_BODY_BYTES) throw new Error('请求内容过大');
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new Error('请求内容过大');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('请求 JSON 格式不正确');
  }
}

function allowedPushEndpoint(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  return host === 'fcm.googleapis.com'
    || host.endsWith('.fcm.googleapis.com')
    || host === 'push.services.mozilla.com'
    || host.endsWith('.push.services.mozilla.com')
    || host === 'web.push.apple.com'
    || host.endsWith('.push.apple.com')
    || host.endsWith('.notify.windows.com');
}

async function subscriptionId(endpoint) {
  const bytes = new TextEncoder().encode(endpoint);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function sendPush(subscription, reminderId, env) {
  const payload = await buildPushPayload({
    data: JSON.stringify({
      ...GENERIC_NOTIFICATION,
      tag: reminderId,
      url: `${env.APP_ORIGIN}/nongru-todo/`,
    }),
    options: { ttl: 86400, urgency: 'high' },
  }, {
    endpoint: subscription.endpoint,
    keys: { p256dh: subscription.p256dh, auth: subscription.auth },
  }, {
    subject: env.VAPID_SUBJECT,
    publicKey: env.VAPID_PUBLIC_KEY,
    privateKey: env.VAPID_PRIVATE_KEY,
  });

  return fetch(subscription.endpoint, payload);
}

async function handleRequest(request, env) {
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request, env) });

  if (!isAllowedOrigin(request, env)) {
    return jsonResponse(request, env, { error: '来源不允许' }, 403);
  }

  if (request.method === 'GET' && url.pathname === '/api/config') {
    if (!env.VAPID_PUBLIC_KEY || env.VAPID_PUBLIC_KEY.startsWith('REPLACE_')) {
      return jsonResponse(request, env, { error: '推送服务器尚未配置 VAPID 公钥' }, 503);
    }
    return jsonResponse(request, env, { vapidPublicKey: env.VAPID_PUBLIC_KEY });
  }

  if (!tokenMatches(request, env)) {
    return jsonResponse(request, env, { error: '推送后台密钥不正确' }, 401);
  }

  if (request.method === 'GET' && url.pathname === '/api/status') {
    const [subscriptions, reminders] = await Promise.all([
      env.DB.prepare('SELECT COUNT(*) AS count FROM subscriptions').first(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM reminders WHERE state = 'pending'").first(),
    ]);
    return jsonResponse(request, env, {
      subscriptions: subscriptions.count,
      pendingReminders: reminders.count,
    });
  }

  if (request.method === 'POST' && url.pathname === '/api/subscribe') {
    const subscription = await readJson(request);
    if (!subscription || !allowedPushEndpoint(subscription.endpoint)
      || !subscription.keys || typeof subscription.keys.p256dh !== 'string'
      || typeof subscription.keys.auth !== 'string') {
      return jsonResponse(request, env, { error: '推送订阅信息无效' }, 400);
    }
    const id = await subscriptionId(subscription.endpoint);
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO subscriptions (id, endpoint, p256dh, auth, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         updated_at = excluded.updated_at`,
    ).bind(id, subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth, now, now).run();
    return jsonResponse(request, env, { ok: true });
  }

  if (request.method === 'DELETE' && url.pathname === '/api/subscribe') {
    const body = await readJson(request);
    if (!body || typeof body.endpoint !== 'string' || !allowedPushEndpoint(body.endpoint)) {
      return jsonResponse(request, env, { error: '推送订阅信息无效' }, 400);
    }
    await env.DB.prepare('DELETE FROM subscriptions WHERE id = ?').bind(await subscriptionId(body.endpoint)).run();
    return jsonResponse(request, env, { ok: true });
  }

  if (request.method === 'POST' && url.pathname === '/api/reminders') {
    const body = await readJson(request);
    if (!body || !Array.isArray(body.items) || body.items.length > MAX_SCHEDULES) {
      return jsonResponse(request, env, { error: `提醒数量必须在 0 到 ${MAX_SCHEDULES} 条之间` }, 400);
    }
    const now = Date.now();
    const uniqueItems = new Map();
    for (const item of body.items) {
      if (!item || typeof item.id !== 'string' || !/^[A-Za-z0-9:_-]{1,180}$/.test(item.id)
        || !Number.isSafeInteger(item.fireAt)
        || item.fireAt < now - 5 * 60 * 1000
        || item.fireAt > now + MAX_FUTURE_MS) {
        return jsonResponse(request, env, { error: '提醒项目无效或时间超出允许范围' }, 400);
      }
      uniqueItems.set(item.id, item.fireAt);
    }

    await env.DB.prepare("DELETE FROM reminders WHERE state IN ('pending', 'failed')").run();
    const statements = Array.from(uniqueItems, ([id, fireAt]) => env.DB.prepare(
      `INSERT INTO reminders (id, fire_at, state, attempts, retry_at, created_at, updated_at)
       VALUES (?, ?, 'pending', 0, 0, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         fire_at = excluded.fire_at,
         state = CASE WHEN reminders.state = 'sent' THEN 'sent' ELSE 'pending' END,
         attempts = CASE WHEN reminders.state = 'sent' THEN reminders.attempts ELSE 0 END,
         retry_at = 0,
         updated_at = excluded.updated_at`,
    ).bind(id, fireAt, now, now));
    for (let i = 0; i < statements.length; i += 100) {
      await env.DB.batch(statements.slice(i, i + 100));
    }
    return jsonResponse(request, env, { ok: true, scheduled: uniqueItems.size });
  }

  if (request.method === 'POST' && url.pathname === '/api/test') {
    const subscriptions = await env.DB.prepare(
      'SELECT id, endpoint, p256dh, auth FROM subscriptions',
    ).all();
    if (!subscriptions.results.length) {
      return jsonResponse(request, env, { error: '尚未注册任何设备，请先在手机上启用推送' }, 409);
    }
    const results = await Promise.all(subscriptions.results.map(async subscription => {
      try {
        const response = await sendPush(subscription, `test-${Date.now()}`, env);
        if (response.status === 404 || response.status === 410) {
          await env.DB.prepare('DELETE FROM subscriptions WHERE id = ?').bind(subscription.id).run();
        }
        return response.ok;
      } catch (error) {
        console.error('测试推送失败', subscription.id, error);
        return false;
      }
    }));
    if (!results.some(Boolean)) return jsonResponse(request, env, { error: '所有设备推送失败，请检查订阅状态' }, 502);
    return jsonResponse(request, env, { ok: true, sent: results.filter(Boolean).length });
  }

  return jsonResponse(request, env, { error: '接口不存在' }, 404);
}

async function sendDueReminders(env) {
  const now = Date.now();
  await env.DB.prepare(
    `UPDATE reminders SET state = 'pending', retry_at = ?, updated_at = ?
     WHERE state = 'sending' AND updated_at < ?`,
  ).bind(now, now, now - 2 * 60 * 1000).run();
  await env.DB.prepare(
    "DELETE FROM reminders WHERE state IN ('sent', 'failed') AND updated_at < ?",
  ).bind(now - 30 * 24 * 60 * 60 * 1000).run();

  const due = await env.DB.prepare(
    `SELECT id, attempts FROM reminders
     WHERE state = 'pending' AND fire_at <= ? AND retry_at <= ?
     ORDER BY fire_at LIMIT 25`,
  ).bind(now, now).all();

  for (const reminder of due.results) {
    const claimed = await env.DB.prepare(
      `UPDATE reminders SET state = 'sending', updated_at = ?
       WHERE id = ? AND state = 'pending'`,
    ).bind(now, reminder.id).run();
    if (!claimed.meta.changes) continue;

    const subscriptions = await env.DB.prepare(
      'SELECT id, endpoint, p256dh, auth FROM subscriptions',
    ).all();
    if (!subscriptions.results.length) {
      await env.DB.prepare(
        "UPDATE reminders SET state = 'failed', updated_at = ? WHERE id = ?",
      ).bind(now, reminder.id).run();
      continue;
    }

    let failed = false;
    for (const subscription of subscriptions.results) {
      try {
        const response = await sendPush(subscription, reminder.id, env);
        if (response.status === 404 || response.status === 410) {
          await env.DB.prepare('DELETE FROM subscriptions WHERE id = ?').bind(subscription.id).run();
        } else if (!response.ok) {
          failed = true;
          console.error('推送服务返回错误', response.status, subscription.id);
        }
      } catch (error) {
        failed = true;
        console.error('发送推送失败', subscription.id, error);
      }
    }

    const attempts = reminder.attempts + 1;
    if (failed && attempts < 4) {
      await env.DB.prepare(
        `UPDATE reminders SET state = 'pending', attempts = ?, retry_at = ?, updated_at = ?
         WHERE id = ?`,
      ).bind(attempts, now + attempts * 60 * 1000, now, reminder.id).run();
    } else {
      await env.DB.prepare(
        'UPDATE reminders SET state = ?, attempts = ?, updated_at = ? WHERE id = ?',
      ).bind(failed ? 'failed' : 'sent', attempts, now, reminder.id).run();
    }
  }
}

export default {
  async fetch(request, env) {
    try {
      return await handleRequest(request, env);
    } catch (error) {
      console.error('推送接口错误', error);
      return jsonResponse(request, env, { error: '推送后台暂时无法处理请求' }, 500);
    }
  },
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(sendDueReminders(env));
  },
};
