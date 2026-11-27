-- Al Ehsan Pre-School Fees — Supabase schema (run once in Supabase → SQL Editor)
-- One JSON document table with Row Level Security by staff role:
--   admin   : everything (max 2 admins)
--   cashier : read all; add payments/receipts/share logs/audit; add & edit students and parents
--   viewer  : read only (management)
--   no role : can only see their own sign-up record until an admin gives a role
-- Payments, receipts, refunds and audit logs can never be deleted by anyone through the app.

create table if not exists public.docs (
  col        text        not null,
  id         text        not null,
  data       jsonb       not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid                 default auth.uid(),
  primary key (col, id)
);
alter table public.docs replica identity full;
create index if not exists docs_col_updated on public.docs (col, updated_at desc);

create table if not exists public.counters (
  key text primary key,
  n   bigint not null default 0
);
alter table public.counters enable row level security; -- only reachable through next_number()

-- full history of every change (backup / forensic trail, admin-readable)
create table if not exists public.docs_history (
  hid        bigserial primary key,
  op         text not null,
  col        text not null,
  id         text not null,
  old_data   jsonb,
  new_data   jsonb,
  changed_by uuid default auth.uid(),
  changed_at timestamptz not null default now()
);
alter table public.docs_history enable row level security;

create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as $$
  select data->>'role' from public.docs where col = 'staff' and id = auth.uid()::text
$$;

create or replace function public.touch_doc() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  if new.col = 'staff' and new.data->>'role' = 'admin' and
     (select count(*) from public.docs where col = 'staff' and data->>'role' = 'admin' and id <> new.id) >= 2 then
    raise exception 'Only 2 admins are allowed';
  end if;
  if new.col = 'staff' and coalesce(new.data->>'role','') not in ('admin','cashier','viewer') then
    raise exception 'Unknown role';
  end if;
  return new;
end $$;
drop trigger if exists docs_touch on public.docs;
create trigger docs_touch before insert or update on public.docs for each row execute function public.touch_doc();

create or replace function public.log_doc() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    insert into public.docs_history(op,col,id,old_data) values ('DELETE', old.col, old.id, old.data);
    return old;
  end if;
  if new.col in ('audit','members') then return new; end if;
  insert into public.docs_history(op,col,id,old_data,new_data)
  values (tg_op, new.col, new.id, case when tg_op = 'UPDATE' then old.data end, new.data);
  return new;
end $$;
drop trigger if exists docs_log on public.docs;
create trigger docs_log after insert or update or delete on public.docs for each row execute function public.log_doc();

-- atomic, gap-free numbering for receipts, invoices and student IDs
create or replace function public.next_number(k text, n int default 1) returns bigint
language plpgsql security definer set search_path = public as $$
declare v bigint;
begin
  if coalesce(public.my_role(),'') not in ('admin','cashier') then raise exception 'Not allowed'; end if;
  if n < 1 or n > 5000 then raise exception 'Bad count'; end if;
  insert into public.counters(key, n) values (k, n)
  on conflict (key) do update set n = public.counters.n + excluded.n
  returning public.counters.n into v;
  return v - n + 1;
end $$;

-- the very first account to call this becomes Admin; afterwards it does nothing
create or replace function public.claim_first_admin() returns text
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(424242);
  if auth.uid() is not null and not exists (select 1 from public.docs where col = 'staff') then
    insert into public.docs(col, id, data)
    values ('staff', auth.uid()::text, jsonb_build_object('role','admin','addedAt',now()));
  end if;
  return public.my_role();
end $$;

grant execute on function public.next_number(text,int), public.claim_first_admin(), public.my_role() to authenticated;
revoke execute on function public.next_number(text,int), public.claim_first_admin() from anon;

alter table public.docs enable row level security;

drop policy if exists docs_read on public.docs;
create policy docs_read on public.docs for select to authenticated using (
  public.my_role() is not null
  or (col = 'members' and id = auth.uid()::text)
);

drop policy if exists docs_insert on public.docs;
create policy docs_insert on public.docs for insert to authenticated with check (
  (col = 'members' and id = auth.uid()::text)
  or public.my_role() = 'admin'
  or (public.my_role() = 'cashier' and col in ('payments','receipts','notify','audit','students','parents'))
);

drop policy if exists docs_update on public.docs;
create policy docs_update on public.docs for update to authenticated
using (
  (col = 'members' and id = auth.uid()::text)
  or (public.my_role() = 'admin' and col not in ('receipts','audit'))
  or (public.my_role() = 'cashier' and col in ('students','parents'))
)
with check (
  (col = 'members' and id = auth.uid()::text)
  or (public.my_role() = 'admin' and col not in ('receipts','audit'))
  or (public.my_role() = 'cashier' and col in ('students','parents'))
);

drop policy if exists docs_delete on public.docs;
create policy docs_delete on public.docs for delete to authenticated using (
  public.my_role() = 'admin' and col not in ('payments','receipts','refunds','audit','invoices')
);

drop policy if exists history_admin on public.docs_history;
create policy history_admin on public.docs_history for select to authenticated using (public.my_role() = 'admin');

-- live updates for every open screen
do $$ begin
  alter publication supabase_realtime add table public.docs;
exception when duplicate_object then null; end $$;

-- Admin-only password reset (staff sign in with phone + password, no email)
create extension if not exists pgcrypto with schema extensions;
create or replace function public.admin_reset_password(target uuid, new_password text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if coalesce(public.my_role(),'') <> 'admin' then raise exception 'Only an Admin can reset passwords'; end if;
  if length(coalesce(new_password,'')) < 8 then raise exception 'Password must be at least 8 characters'; end if;
  update auth.users set encrypted_password = extensions.crypt(new_password, extensions.gen_salt('bf')), updated_at = now() where id = target;
  if not found then raise exception 'User not found'; end if;
  insert into public.docs(col, id, data)
  values ('audit', replace(gen_random_uuid()::text,'-',''),
          jsonb_build_object('at', to_char(now() at time zone 'utc','YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'user', auth.uid()::text, 'role','admin',
                             'action','password.reset', 'target', target::text, 'info','Password reset by Admin'));
end $$;
revoke execute on function public.admin_reset_password(uuid, text) from public, anon;
grant execute on function public.admin_reset_password(uuid, text) to authenticated;
revoke execute on function public.touch_doc(), public.log_doc() from authenticated, anon, public;

-- Admin-only: delete a student together with all their invoices, payments, receipts and refunds (wrong/test entries).
create or replace function public.admin_purge_student(student_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  pay_ids text[]; rcpts text[]; n_inv int; n_pay int; n_ref int; sname text; adm text; total numeric;
begin
  if coalesce(public.my_role(),'') <> 'admin' then raise exception 'Only an Admin can delete a student completely'; end if;
  select trim(coalesce(data->>'first','')||' '||coalesce(data->>'last','')), data->>'admNo' into sname, adm
    from public.docs where col = 'students' and id = student_id;
  if not found then raise exception 'Student not found'; end if;
  select array_agg(id), array_agg(data->>'receiptNo'), coalesce(sum((data->>'amount')::numeric),0)
    into pay_ids, rcpts, total from public.docs where col = 'payments' and data->>'studentId' = student_id;
  delete from public.docs where col = 'receipts' and id = any(coalesce(rcpts,'{}'));
  delete from public.docs where col = 'notify' and data->>'paymentId' = any(coalesce(pay_ids,'{}'));
  delete from public.docs where col = 'payments' and data->>'studentId' = student_id; get diagnostics n_pay = row_count;
  delete from public.docs where col = 'invoices' and data->>'studentId' = student_id; get diagnostics n_inv = row_count;
  delete from public.docs where col = 'refunds' and data->>'studentId' = student_id; get diagnostics n_ref = row_count;
  delete from public.docs where col = 'students' and id = student_id;
  insert into public.docs(col, id, data)
  values ('audit', replace(gen_random_uuid()::text,'-',''),
          jsonb_build_object('at', to_char(now() at time zone 'utc','YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'user', auth.uid()::text, 'role','admin',
            'action','student.purge', 'target', coalesce(adm,''),
            'info', sname||' deleted with full history: '||n_inv||' invoices, '||n_pay||' payments (paise '||total||'), '||n_ref||' refunds. Copies kept in docs_history.'));
  return jsonb_build_object('invoices', n_inv, 'payments', n_pay, 'refunds', n_ref);
end $$;
revoke execute on function public.admin_purge_student(text) from public, anon;
grant execute on function public.admin_purge_student(text) to authenticated;
