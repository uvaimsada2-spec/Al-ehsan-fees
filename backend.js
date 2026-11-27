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

  /* people: staff are found through their own `members` record (name, phone, designation) */
  async function memberRows(filter) {
    let qb = sb.from('docs').select('id,data').eq('col', 'members');
    if (filter) qb = filter(qb);
    const { data } = await qb.limit(50); return data || [];
  }
  const label = (d) => d ? [d.name, d.designation, d.phone].filter(Boolean).join(' · ') : '';
  const prof = (id, d) => ({ id, name: label(d), email: null, avatarUrl: '', color: '#143745', isMe: !!user && id === user.id, guest: false, roles: null });
  const meta = () => (user && user.user_metadata) || {};
  const usr = {
    async me() { return { id: user.id, name: meta().name || '', email: null, isOwner: false, canEdit: false, avatarUrl: '', color: '#143745' }; },
    async id() { return user.id; },
    async isOwner() { return false; },
    async canEdit() { return false; },
    async can() { return null; },
    async profiles(ids) { ids = [].concat(ids); const rows = ids.length ? await memberRows((qb) => qb.in('id', ids)) : []; const out = {}; ids.forEach((i) => { const r = rows.find((x) => x.id === i); out[i] = prof(i, r && r.data); }); return out; },
    async search(q) { const s = String(q || '').replace(/[^\p{L}\p{N} ]/gu, '').trim(); const rows = await memberRows(s ? (qb) => qb.or('data->>name.ilike.*' + s + '*,data->>phone.ilike.*' + s + '*') : null); return rows.filter((r) => r.data && r.data.name).map((r) => prof(r.id, r.data)); }
  };

  /* staff sign in with phone number + their own password; no email, no confirmation */
  const DESIGNATIONS = ['Principal', 'Trustee / Management', 'Office Admin', 'Accountant', 'Cashier / Fee Clerk', 'Teacher', 'Other'];
  const normPhone = (v) => { let d = String(v || '').replace(/\D/g, ''); if (d.length === 10) d = '91' + d; return d; };
  const phoneEmail = (d) => d + '@staff.alehsan.app';
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function loginScreen() {
    return new Promise((resolve) => {
      const eye = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
      const pw = (name, ac) => '<span style="position:relative;display:block"><input name="' + name + '" type="password" autocomplete="' + ac + '" style="' + inp + ';padding-right:52px"><button type="button" data-eye aria-label="Show password" style="position:absolute;right:4px;top:50%;transform:translateY(-50%);width:44px;height:44px;border:0;background:none;color:#857C6E;cursor:pointer;display:grid;place-items:center">' + eye + '</button></span>';
      const inp = 'font-size:16px;padding:11px 12px;border-radius:14px;border:1px solid #EEDFC8;background:#FFFDF8;width:100%;box-sizing:border-box;font-family:inherit';
      const lab = 'display:grid;gap:5px;font-size:13px;font-weight:700;color:#3B4A52';
      const w = document.createElement('div');
      w.style.cssText = 'position:fixed;inset:0;z-index:100;display:grid;place-items:center;padding:16px;background:#FFF9EE;overflow:auto;font-family:Nunito,system-ui,sans-serif';
      w.innerHTML =
        '<div style="width:min(420px,100%);background:#fff;border-radius:26px;overflow:hidden;box-shadow:0 20px 60px rgba(120,90,40,.15);border:1px solid #F1E6D4">' +
        '<div style="background:#143745;padding:26px 24px 22px;text-align:center;color:#FBF3DF">' +
        '<img src="icons/icon-192.png" alt="Al Ehsan Academy" style="width:92px;height:92px;border-radius:20px">' +
        '<div style="font-weight:900;letter-spacing:.06em;margin-top:10px">AL EHSAN PRE-SCHOOL</div><div style="width:60px;height:3px;background:#C0A583;margin:8px auto 4px;border-radius:3px"></div><div style="font-size:13px;color:#E9D7B8">Fee Management</div></div>' +
        '<div style="display:flex;gap:6px;padding:16px 22px 0"><button type="button" data-tab="in" style="flex:1;min-height:42px;border-radius:999px;border:1px solid #EEDDC3;font-weight:800;cursor:pointer;font-family:inherit">Sign in</button><button type="button" data-tab="up" style="flex:1;min-height:42px;border-radius:999px;border:1px solid #EEDDC3;font-weight:800;cursor:pointer;font-family:inherit">Create account</button></div>' +
        '<form style="padding:16px 22px 22px;display:grid;gap:12px">' +
        '<div data-up style="display:grid;gap:12px"><label style="' + lab + '">Full name<input name="n" autocomplete="name" style="' + inp + '"></label>' +
        '<label style="' + lab + '">Your work at the academy<select name="d" style="' + inp + '"><option value="">Choose…</option>' + DESIGNATIONS.map((x) => '<option>' + esc(x) + '</option>').join('') + '</select></label></div>' +
        '<label style="' + lab + '">Phone number<input name="ph" type="tel" inputmode="tel" autocomplete="tel" placeholder="10-digit mobile number" style="' + inp + '"></label>' +
        '<label style="' + lab + '">Password' + pw('p', 'current-password') + '</label>' +
        '<label data-up style="' + lab + '">Confirm password' + pw('p2', 'new-password') + '</label>' +
        '<p data-up style="margin:0;font-size:12.5px;color:#857C6E">Make a new password only for this app, at least 8 characters. Do not use your Gmail or bank password.</p>' +
        '<button data-go style="min-height:46px;border:0;border-radius:999px;background:#1F5A68;color:#fff;font-weight:800;font-size:15px;cursor:pointer;font-family:inherit">Sign in</button>' +
        '<button type="button" data-in data-forgot style="background:none;border:0;color:#1F5A68;font-weight:700;font-size:14px;cursor:pointer;font-family:inherit;text-decoration:underline">Forgot password?</button>' +
        '<div data-help style="display:none;background:#FFF7E8;border:1px solid #EEDCBD;border-radius:16px;padding:12px 14px;font-size:13.5px;color:#4A4033;line-height:1.5"><b>Forgot your password?</b><br>Ask the school Admin to set a new one for you: <b>User Management → Reset password</b>. Then sign in here with your phone number and the new password.<br><span style="color:#857C6E">If you are the only Admin, ask the person who set up the app to reset it.</span></div>' +
        '<p data-msg style="margin:0;font-size:13px;color:#B23A2B;text-align:center"></p></form></div>';
      document.body.append(w);
      const f = w.querySelector('form'), msg = w.querySelector('[data-msg]'), btn = w.querySelector('[data-go]');
      let mode = 'in';
      const setMode = (m) => {
        mode = m; msg.textContent = '';
        w.querySelectorAll('[data-up]').forEach((x) => { x.style.display = m === 'up' ? '' : 'none'; });
        w.querySelectorAll('[data-in]').forEach((x) => { x.style.display = m === 'in' ? '' : 'none'; });
        w.querySelector('[data-help]').style.display = 'none';
        w.querySelectorAll('[data-tab]').forEach((b) => { const on = b.dataset.tab === m; b.style.background = on ? '#143745' : '#fff'; b.style.color = on ? '#fff' : '#143745'; });
        btn.textContent = m === 'up' ? 'Create account' : 'Sign in';
        f.p.autocomplete = m === 'up' ? 'new-password' : 'current-password';
      };
      w.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => setMode(b.dataset.tab); });
      w.querySelectorAll('[data-eye]').forEach((b) => { b.onclick = () => { const i = b.previousElementSibling; const show = i.type === 'password'; i.type = show ? 'text' : 'password'; b.style.color = show ? '#1F5A68' : '#857C6E'; b.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); b.innerHTML = show ? eye.replace('</svg>', '<path d="M3 3l18 18"/></svg>') : eye; }; });
      w.querySelector('[data-forgot]').onclick = () => { const hp = w.querySelector('[data-help]'); hp.style.display = hp.style.display === 'none' ? 'block' : 'none'; };
      setMode('in');
      f.onsubmit = async (e) => {
        e.preventDefault(); msg.style.color = '#B23A2B'; msg.textContent = '';
        const ph = normPhone(f.ph.value), password = f.p.value;
        if (ph.length < 11 || ph.length > 15) { msg.textContent = 'Enter a valid mobile number.'; return; }
        if (password.length < 8) { msg.textContent = 'Password must be at least 8 characters.'; return; }
        btn.disabled = true; btn.style.opacity = '.6';
        try {
          let r;
          if (mode === 'up') {
            const name = f.n.value.trim(), designation = f.d.value;
            if (name.length < 2) { msg.textContent = 'Enter your full name.'; return; }
            if (!designation) { msg.textContent = 'Choose your work at the academy.'; return; }
            if (password !== f.p2.value) { msg.textContent = 'The two passwords do not match.'; return; }
            r = await sb.auth.signUp({ email: phoneEmail(ph), password, options: { data: { name, designation, phone: '+' + ph } } });
            if (r.error && /already registered|already exists/i.test(r.error.message)) { msg.textContent = 'This phone number already has an account. Please sign in.'; setMode('in'); return; }
          } else {
            r = await sb.auth.signInWithPassword({ email: phoneEmail(ph), password });
            if (r.error && /invalid login/i.test(r.error.message)) { msg.textContent = 'Phone number or password is wrong.'; return; }
          }
          if (r.error) { msg.textContent = r.error.message; return; }
          if (!r.data.session) { msg.textContent = 'Account created, but the database still asks for email confirmation. Ask the admin to turn off "Confirm email" in Supabase.'; return; }
          w.remove(); resolve(r.data.session);
        } finally { btn.disabled = false; btn.style.opacity = ''; }
      };
    });
  }

  window.ALE_BACKEND = {
    async ready() {
      let { data: { session } } = await sb.auth.getSession();
      if (!session) session = await loginScreen();
      user = session.user;
      const m = meta();
      await sb.from('docs').upsert({ col: 'members', id: user.id, data: { name: m.name || '', designation: m.designation || '', phone: m.phone || '', at: new Date().toISOString() } });
      await sb.rpc('claim_first_admin');
      return { db: { doc, collection }, usr, me: { id: user.id, isOwner: false } };
    },
    async nextNumber(key, count = 1) { const { data, error } = await sb.rpc('next_number', { k: key, n: count }); fail(error); return Number(data); },
    async signOut() { await sb.auth.signOut(); },
    async purgeStudent(id) { const { error } = await sb.rpc('admin_purge_student', { student_id: id }); fail(error); },
    async resetPassword(target, password) { const { error } = await sb.rpc('admin_reset_password', { target, new_password: password }); fail(error); }
  };
})();
