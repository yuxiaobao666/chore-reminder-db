// Cloudflare Pages Functions：家务清单接口
// 路由：/api/login、/api/data、/api/chores、/api/chores/:id、/api/chores/:id/complete
//       /api/completions/:id、/api/export、/api/import

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};

const tokenEncoder = new TextEncoder();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function base64url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function tokenFor(passcode) {
  const key = await crypto.subtle.importKey(
    'raw',
    tokenEncoder.encode(passcode),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, tokenEncoder.encode('chore-tracker-token-v1'));
  return base64url(new Uint8Array(signature));
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function cleanText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function cleanInterval(value, fallback = 7) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.min(Math.max(Math.round(num), 1), 3650);
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

async function requireAuth(request, env) {
  if (!env.APP_PASSCODE) return json({ error: '服务端未配置 APP_PASSCODE' }, 500);
  const header = request.headers.get('authorization') || '';
  const given = header.replace(/^Bearer\s+/i, '').trim();
  const expected = await tokenFor(env.APP_PASSCODE);
  if (!given || !safeEqual(given, expected)) return json({ error: '未授权，请重新输入口令' }, 401);
  return null;
}

async function handleLogin(request, env) {
  if (!env.APP_PASSCODE) return json({ error: '服务端未配置 APP_PASSCODE' }, 500);
  const body = await readJson(request);
  const passcode = body && typeof body.passcode === 'string' ? body.passcode : '';
  const expected = await tokenFor(env.APP_PASSCODE);
  const given = passcode ? await tokenFor(passcode) : '';
  if (!given || !safeEqual(given, expected)) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return json({ error: '口令不正确' }, 401);
  }
  return json({ token: expected });
}

async function getData(env) {
  const [choresResult, completionsResult] = await env.DB.batch([
    env.DB.prepare(
      `SELECT c.id, c.name, c.category, c.interval_days, c.note, c.created_at,
              (SELECT MAX(completed_at) FROM completions WHERE chore_id = c.id) AS last_done,
              (SELECT COUNT(*) FROM completions WHERE chore_id = c.id) AS done_count
         FROM chores c
        ORDER BY c.created_at ASC`,
    ),
    env.DB.prepare(
      `SELECT id, chore_id, completed_at, created_at
         FROM completions
        ORDER BY completed_at DESC, created_at DESC
        LIMIT 5000`,
    ),
  ]);

  return json({
    chores: choresResult.results || [],
    completions: completionsResult.results || [],
  });
}

async function createChore(request, env) {
  const body = await readJson(request);
  const name = cleanText(body && body.name, 60);
  if (!name) return json({ error: '请填写家务名称' }, 400);

  const record = {
    id: crypto.randomUUID(),
    name,
    category: cleanText(body.category, 20) || '未分类',
    interval_days: cleanInterval(body.interval_days),
    note: cleanText(body.note, 200),
    created_at: new Date().toISOString(),
  };

  await env.DB.prepare(
    'INSERT INTO chores (id, name, category, interval_days, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(record.id, record.name, record.category, record.interval_days, record.note, record.created_at)
    .run();

  return json({ chore: record }, 201);
}

async function updateChore(request, env, id) {
  const body = await readJson(request);
  if (!body) return json({ error: '请求内容无效' }, 400);

  const fields = [];
  const values = [];

  if ('name' in body) {
    const name = cleanText(body.name, 60);
    if (!name) return json({ error: '家务名称不能为空' }, 400);
    fields.push('name = ?');
    values.push(name);
  }
  if ('category' in body) {
    fields.push('category = ?');
    values.push(cleanText(body.category, 20) || '未分类');
  }
  if ('interval_days' in body) {
    fields.push('interval_days = ?');
    values.push(cleanInterval(body.interval_days));
  }
  if ('note' in body) {
    fields.push('note = ?');
    values.push(cleanText(body.note, 200));
  }

  if (!fields.length) return json({ error: '没有需要更新的内容' }, 400);

  const result = await env.DB.prepare(`UPDATE chores SET ${fields.join(', ')} WHERE id = ?`)
    .bind(...values, id)
    .run();

  if (!result.meta || result.meta.changes === 0) return json({ error: '家务不存在' }, 404);
  return json({ ok: true });
}

async function deleteChore(env, id) {
  const existing = await env.DB.prepare('SELECT id FROM chores WHERE id = ?').bind(id).first();
  if (!existing) return json({ error: '家务不存在' }, 404);

  await env.DB.batch([
    env.DB.prepare('DELETE FROM completions WHERE chore_id = ?').bind(id),
    env.DB.prepare('DELETE FROM chores WHERE id = ?').bind(id),
  ]);

  return json({ ok: true });
}

async function completeChore(request, env, id) {
  const body = await readJson(request);
  const date = body && DATE_RE.test(body.date || '') ? body.date : null;
  if (!date) return json({ error: '日期格式应为 YYYY-MM-DD' }, 400);

  const chore = await env.DB.prepare('SELECT id FROM chores WHERE id = ?').bind(id).first();
  if (!chore) return json({ error: '家务不存在' }, 404);

  const duplicate = await env.DB.prepare(
    'SELECT id FROM completions WHERE chore_id = ? AND completed_at = ?',
  )
    .bind(id, date)
    .first();
  if (duplicate) return json({ ok: true, id: duplicate.id, duplicate: true });

  const completionId = crypto.randomUUID();
  await env.DB.prepare(
    'INSERT INTO completions (id, chore_id, completed_at, created_at) VALUES (?, ?, ?, ?)',
  )
    .bind(completionId, id, date, new Date().toISOString())
    .run();

  return json({ ok: true, id: completionId }, 201);
}

async function deleteCompletion(env, id) {
  const result = await env.DB.prepare('DELETE FROM completions WHERE id = ?').bind(id).run();
  if (!result.meta || result.meta.changes === 0) return json({ error: '记录不存在' }, 404);
  return json({ ok: true });
}

async function exportData(env) {
  const [choresResult, completionsResult] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM chores ORDER BY created_at ASC'),
    env.DB.prepare('SELECT * FROM completions ORDER BY completed_at DESC, created_at DESC'),
  ]);

  return json({
    version: 1,
    exported_at: new Date().toISOString(),
    chores: choresResult.results || [],
    completions: completionsResult.results || [],
  });
}

async function importData(request, env) {
  const body = await readJson(request);
  if (!body || !Array.isArray(body.chores)) {
    return json({ error: '导入文件格式不正确，缺少 chores 列表' }, 400);
  }

  const choreIds = new Set();
  const choreRows = [];
  for (const raw of body.chores.slice(0, 500)) {
    const name = cleanText(raw && raw.name, 60);
    if (!name) continue;
    let id = raw && typeof raw.id === 'string' && UUID_RE.test(raw.id) ? raw.id : crypto.randomUUID();
    if (choreIds.has(id)) id = crypto.randomUUID();
    choreIds.add(id);
    choreRows.push({
      id,
      name,
      category: cleanText(raw.category, 20) || '未分类',
      interval_days: cleanInterval(raw.interval_days),
      note: cleanText(raw.note, 200),
      created_at: typeof raw.created_at === 'string' ? raw.created_at : new Date().toISOString(),
    });
  }

  const completions = Array.isArray(body.completions) ? body.completions.slice(0, 20000) : [];
  const completionRows = [];
  for (const raw of completions) {
    if (!raw || !choreIds.has(raw.chore_id)) continue;
    if (!DATE_RE.test(raw.completed_at || '')) continue;
    completionRows.push({
      id: typeof raw.id === 'string' && UUID_RE.test(raw.id) ? raw.id : crypto.randomUUID(),
      chore_id: raw.chore_id,
      completed_at: raw.completed_at,
      created_at: typeof raw.created_at === 'string' ? raw.created_at : new Date().toISOString(),
    });
  }

  const statements = [
    env.DB.prepare('DELETE FROM completions'),
    env.DB.prepare('DELETE FROM chores'),
  ];
  for (const row of choreRows) {
    statements.push(
      env.DB.prepare(
        'INSERT OR IGNORE INTO chores (id, name, category, interval_days, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).bind(row.id, row.name, row.category, row.interval_days, row.note, row.created_at),
    );
  }
  for (const row of completionRows) {
    statements.push(
      env.DB.prepare(
        'INSERT OR IGNORE INTO completions (id, chore_id, completed_at, created_at) VALUES (?, ?, ?, ?)',
      ).bind(row.id, row.chore_id, row.completed_at, row.created_at),
    );
  }

  // 分批执行，避免单次语句过多
  for (let i = 0; i < statements.length; i += 200) {
    await env.DB.batch(statements.slice(i, i + 200));
  }

  return json({ ok: true, chores: choreRows.length, completions: completionRows.length });
}

export async function onRequest({ request, env }) {
  try {
    if (!env.DB) return json({ error: 'D1 数据库未绑定，请检查 wrangler.toml 或 Pages 设置' }, 500);

    const url = new URL(request.url);
    const route = url.pathname.split('/').filter(Boolean).slice(1);
    const method = request.method;

    if (route.length === 1 && route[0] === 'login' && method === 'POST') {
      return await handleLogin(request, env);
    }

    const unauthorized = await requireAuth(request, env);
    if (unauthorized) return unauthorized;

    if (route.length === 1 && route[0] === 'data' && method === 'GET') {
      return await getData(env);
    }
    if (route.length === 1 && route[0] === 'chores' && method === 'POST') {
      return await createChore(request, env);
    }
    if (route.length === 2 && route[0] === 'chores' && method === 'PATCH') {
      return await updateChore(request, env, route[1]);
    }
    if (route.length === 2 && route[0] === 'chores' && method === 'DELETE') {
      return await deleteChore(env, route[1]);
    }
    if (route.length === 3 && route[0] === 'chores' && route[2] === 'complete' && method === 'POST') {
      return await completeChore(request, env, route[1]);
    }
    if (route.length === 2 && route[0] === 'completions' && method === 'DELETE') {
      return await deleteCompletion(env, route[1]);
    }
    if (route.length === 1 && route[0] === 'export' && method === 'GET') {
      return await exportData(env);
    }
    if (route.length === 1 && route[0] === 'import' && method === 'POST') {
      return await importData(request, env);
    }

    return json({ error: '接口不存在' }, 404);
  } catch (error) {
    return json({ error: `服务器错误：${error && error.message ? error.message : error}` }, 500);
  }
}
