/* Al Ehsan Pre-School Fees — Supabase backend adapter (open source, MIT)
   Gives the app the same small db/user interface it uses inside Claude,
   backed by one Postgres table `docs` with Row Level Security (see supabase/schema.sql). */
(function () {
  const cfg = window.ALE_CONFIG || {};
  if (!cfg.supabaseUrl || /YOUR-PROJECT/.test(cfg.supabaseUrl) || !window.supabase) { window.ALE_BACKEND = null; return; }
  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: true } });
  let user = null;
  const listeners = {}; // col -> Set(fn(eventType,id,data))
  let channel = null;

  const snap = (id, d) => ({ id, exists: !!d, data: () => (d || undefined), metadata: { fromCache: false, hasPendingWrites: false } });
  const fail = (error) => { if (error) { const e = new Error(error.message || 'Database error'); e.code = 'invalid_argument'; throw e; } };

  function startRealtime() {
    if (channel) return;
    channel = sb.channel('ale-docs')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'docs' }, (p) => {
        const row = p.eventType === 'DELETE' ? p.old : p.new;
        if (!row || !row.col) return;
        (listeners[row.col] || new Set()).forEach((fn) => fn(p.eventType, row.id, p.new && p.new.data));
      })
      .subscribe();
  }

  // apply our own successful writes at once (realtime confirms them a moment later)
  const local = (col, type, id, data) => (listeners[col] || new Set()).forEach((fn) => fn(type, id, data));

  function doc(path) {
    const [col, id] = path.split('/');
    return {
      id, path,
      async get() { const { data, error } = await sb.from('docs').select('data').eq('col', col).eq('id', id).maybeSingle(); fail(error); return snap(id, data && data.data); },
      async set(d) { let { error } = await sb.from('docs').upsert({ col, id, data: d }); if (error && error.code === '42501') ({ error } = await sb.from('docs').insert({ col, id, data: d })); fail(error); local(col, 'UPSERT', id, d); },
      async update(d) { const s = await this.get(); if (!s.exists) { const e = new Error('Record not found'); e.code = 'invalid_argument'; throw e; } await this.set({ ...s.data(), ...d }); },
      async delete() { const { error } = await sb.from('docs').delete().eq('col', col).eq('id', id); fail(error); local(col, 'DELETE', id); },
      async acquire() { return { acquired: true }; }
    };
  }

  function collection(col) {
    let lim = 0;
    const q = {
      orderBy() { return q; },
      limit(n) { lim = n; return q; },
      doc: (id) => doc(col + '/' + (id || crypto.randomUUID().replace(/-/g, ''))),
      onSnapshot(next, err) {
        const map = new Map(); let ready = false; let t = 0;
        const emit = () => { const docs = [...map].map(([id, d]) => snap(id, d)); next({ docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: { fromCache: false, hasPendingWrites: false } }); };
        const fn = (type, id, data) => { if (type === 'DELETE') map.delete(id); else map.set(id, data); if (ready) { clearTimeout(t); t = setTimeout(emit, 60); } };
        (listeners[col] = listeners[col] || new Set()).add(fn);
        startRealtime();
        (async () => {
          try {
            if (lim) {
              const { data, error } = await sb.from('docs').select('id,data').eq('col', col).order('updated_at', { ascending: false }).limit(lim); fail(error);
              data.forEach((r) => map.set(r.id, r.data));
            } else {
              for (let f = 0; ; f += 1000) {
                const { data, error } = await sb.from('docs').select('id,data').eq('col', col).order('id').range(f, f + 999); fail(error);
                data.forEach((r) => map.set(r.id, r.data)); if (data.length < 1000) break;
              }
            }
            ready = true; emit();
          } catch (e) { err && err({ code: 'unavailable', message: e.message }); }
        })();
        return () => listeners[col].delete(fn);
      }
    };
    return q;
  }

  /* people: staff are found through their own `members` record (email) */
  async function memberRows(filter) {
    let qb = sb.from('docs').select('id,data').eq('col', 'members');
    if (filter) qb = filter(qb);
    const { data } = await qb.limit(50); return data || [];
  }
  const prof = (id, email) => ({ id, name: email || '', email: email || null, avatarUrl: '', color: '#143745', isMe: !!user && id === user.id, guest: false, roles: null });
  const usr = {
    async me() { return { id: user.id, name: user.email, email: user.email, isOwner: false, canEdit: false, avatarUrl: '', color: '#143745' }; },
    async id() { return user.id; },
    async isOwner() { return false; },
    async canEdit() { return false; },
    async can() { return null; },
    async profiles(ids) { ids = [].concat(ids); const rows = ids.length ? await memberRows((qb) => qb.in('id', ids)) : []; const out = {}; ids.forEach((i) => { const r = rows.find((x) => x.id === i); out[i] = prof(i, r && r.data.email); }); return out; },
    async search(q) { const rows = await memberRows(q ? (qb) => qb.ilike('data->>email', '%' + q.replace(/[%_]/g, '') + '%') : null); return rows.map((r) => prof(r.id, r.data.email)); }
  };

  function loginScreen() {
    return new Promise((resolve) => {
      const w = document.createElement('div');
      w.style.cssText = 'position:fixed;inset:0;z-index:100;display:grid;place-items:center;padding:16px;background:#143745';
      w.innerHTML = '<form style="background:#FBF3DF;color:#242424;border-radius:22px;padding:28px;width:min(400px,100%);display:grid;gap:12px;font:15px/1.5 \'Plus Jakarta Sans\',system-ui,sans-serif">' +
        '<img src="icons/icon-192.png" alt="Al Ehsan Academy" style="width:96px;height:96px;margin:0 auto;border-radius:18px">' +
        '<h1 style="margin:0;text-align:center;font-size:22px;color:#143745">Al Ehsan Pre-School Fees</h1>' +
        '<label style="display:grid;gap:4px;font-size:13px;font-weight:600">Email<input name="e" type="email" required autocomplete="username" style="font-size:16px;padding:10px;border-radius:10px;border:1px solid #E7DCCD"></label>' +
        '<label style="display:grid;gap:4px;font-size:13px;font-weight:600">Password<input name="p" type="password" required minlength="8" autocomplete="current-password" style="font-size:16px;padding:10px;border-radius:10px;border:1px solid #E7DCCD"></label>' +
        '<button style="min-height:44px;border:0;border-radius:11px;background:#143745;color:#fff;font-weight:700;font-size:15px;cursor:pointer">Sign in</button>' +
        '<button type="button" data-up style="min-height:40px;border:1px solid #C0A583;border-radius:11px;background:transparent;color:#143745;font-weight:600;cursor:pointer">Create staff account</button>' +
        '<p data-msg style="margin:0;font-size:13px;color:#B23A2B;text-align:center"></p></form>';
      document.body.append(w);
      const f = w.querySelector('form'), msg = w.querySelector('[data-msg]');
      const go = async (signup) => {
        msg.style.color = '#B23A2B'; msg.textContent = '';
        const email = f.e.value.trim(), password = f.p.value;
        if (!email || password.length < 8) { msg.textContent = 'Enter email and a password of at least 8 characters.'; return; }
        const r = signup ? await sb.auth.signUp({ email, password }) : await sb.auth.signInWithPassword({ email, password });
        if (r.error) { msg.textContent = r.error.message; return; }
        if (!r.data.session) { msg.style.color = '#1F7A4D'; msg.textContent = 'Account created. Check your email to confirm, then sign in.'; return; }
        w.remove(); resolve(r.data.session);
      };
      f.onsubmit = (e) => { e.preventDefault(); go(false); };
      w.querySelector('[data-up]').onclick = () => go(true);
    });
  }

  window.ALE_BACKEND = {
    async ready() {
      let { data: { session } } = await sb.auth.getSession();
      if (!session) session = await loginScreen();
      user = session.user;
      await sb.from('docs').upsert({ col: 'members', id: user.id, data: { email: user.email, at: new Date().toISOString() } });
      await sb.rpc('claim_first_admin');
      return { db: { doc, collection }, usr, me: { id: user.id, isOwner: false } };
    },
    async nextNumber(key, count = 1) { const { data, error } = await sb.rpc('next_number', { k: key, n: count }); fail(error); return Number(data); },
    async signOut() { await sb.auth.signOut(); }
  };
})();
