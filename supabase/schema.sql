-- THE FERRYMAN 飛輪訂位：Supabase 資料庫。到 Supabase 的 SQL Editor 整段貼上執行一次即可。
-- 資料表全部鎖住，網頁只能透過下方函式操作；公開函式不會回傳姓名或電話。

create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);
create table if not exists public.classes (
  id bigint generated always as identity primary key,
  date text not null check (date ~ '^\d{4}-\d{2}-\d{2}$'),
  start text not null check (start ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  "end" text not null check ("end" ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  state text not null check (state in ('open', 'closed', 'cancelled')),
  instructor text not null default '' check (char_length(instructor) <= 60)
);
create table if not exists public.bookings (
  id bigint generated always as identity primary key,
  class_id bigint not null references public.classes(id) on delete cascade,
  seat int not null check (seat between 1 and 10),
  name text not null,
  phone text not null,
  created timestamptz not null default now(),
  cancelled timestamptz
);
create unique index if not exists occupied on public.bookings (class_id, seat) where cancelled is null;

alter table public.admins enable row level security;
alter table public.classes enable row level security;
alter table public.bookings enable row level security;
revoke all on public.admins, public.classes, public.bookings from anon, authenticated;

-- 內部輔助函式（不開放給網頁直接呼叫）
create or replace function public._now_tw() returns text language sql stable as
$$ select to_char(now() at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') $$;

create or replace function public._fail(code text, msg text) returns void language plpgsql as
$$ begin raise exception '%', msg using errcode = code; end $$;

create or replace function public._require_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not exists (select 1 from admins where user_id = auth.uid()) then
    perform _fail('PT401', '請先登入');
  end if;
end $$;

create or replace function public._clean_identity(p_name text, p_phone text, out o_name text, out o_phone text)
language plpgsql immutable as $$
begin
  o_name := regexp_replace(btrim(normalize(coalesce(p_name, ''), NFKC)), '\s+', ' ', 'g');
  o_phone := regexp_replace(regexp_replace(normalize(coalesce(p_phone, ''), NFKC), '[\s()-]', '', 'g'), '^\+8869', '09');
  if o_name = '' or char_length(o_name) > 60 or o_phone !~ '^09\d{8}$' then
    perform _fail('PT400', '請填寫姓名及有效的台灣手機號碼');
  end if;
end $$;

create or replace function public._class_json(c public.classes, p_admin boolean) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', c.id, 'date', c.date, 'start', c.start, 'end', c."end", 'state', c.state,
    'instructor', c.instructor, 'started', (c.date || ' ' || c.start) <= _now_tw(),
    'occupied', coalesce((select jsonb_agg(b.seat order by b.seat) from bookings b
                          where b.class_id = c.id and b.cancelled is null), '[]'::jsonb)
  ) || case when p_admin then jsonb_build_object('bookings', coalesce((
    select jsonb_agg(jsonb_build_object('id', b.id, 'seat', b.seat, 'name', b.name, 'phone', b.phone,
                                        'created', b.created, 'cancelled', b.cancelled) order by b.seat, b.id)
    from bookings b where b.class_id = c.id), '[]'::jsonb)) else '{}'::jsonb end
$$;

-- 公開功能
create or replace function public.list_classes() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(_class_json(c, false) order by c.date, c.start, c.id), '[]'::jsonb)
  from classes c where (c.date || ' ' || c.start) > _now_tw() and c.state <> 'cancelled'
$$;

create or replace function public.book_seat(p_class bigint, p_seat int, p_name text, p_phone text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c classes; who record;
begin
  select * into c from classes where id = p_class;
  if not found then perform _fail('PT404', '找不到課程'); end if;
  if p_seat not between 1 and 10 then perform _fail('PT400', '車位不存在'); end if;
  if (c.date || ' ' || c.start) <= _now_tw() or c.state <> 'open' then perform _fail('PT409', '本堂課已停止訂位'); end if;
  select * into who from _clean_identity(p_name, p_phone);
  insert into bookings(class_id, seat, name, phone) values (c.id, p_seat, who.o_name, who.o_phone)
    on conflict (class_id, seat) where cancelled is null do nothing;
  if not found then perform _fail('PT409', '這個車位已被預約，請選其他車位'); end if;
  return '{"ok":true}'::jsonb;
end $$;

create or replace function public.cancel_seat(p_class bigint, p_seat int, p_name text, p_phone text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c classes; who record;
begin
  select * into c from classes where id = p_class;
  if not found then perform _fail('PT404', '找不到課程'); end if;
  if (c.date || ' ' || c.start) <= _now_tw() or c.state = 'cancelled' then perform _fail('PT409', '本堂課已停止接受線上取消'); end if;
  select * into who from _clean_identity(p_name, p_phone);
  update bookings set cancelled = now()
    where class_id = c.id and seat = p_seat and cancelled is null and name = who.o_name and phone = who.o_phone;
  if not found then perform _fail('PT404', '找不到符合資料的有效訂位'); end if;
  return '{"ok":true}'::jsonb;
end $$;

-- 依姓名電話取消：只有一筆就直接取消，多筆則回傳車位讓使用者選
create or replace function public.cancel_by_identity(p_class bigint, p_name text, p_phone text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c classes; who record; seats int[];
begin
  select * into c from classes where id = p_class;
  if not found then perform _fail('PT404', '找不到課程'); end if;
  if (c.date || ' ' || c.start) <= _now_tw() or c.state = 'cancelled' then perform _fail('PT409', '本堂課已停止接受線上取消'); end if;
  select * into who from _clean_identity(p_name, p_phone);
  select array_agg(seat order by seat) into seats from bookings
    where class_id = c.id and name = who.o_name and phone = who.o_phone and cancelled is null;
  if seats is null then perform _fail('PT404', '找不到符合資料的有效訂位'); end if;
  if array_length(seats, 1) > 1 then return jsonb_build_object('seats', to_jsonb(seats)); end if;
  update bookings set cancelled = now()
    where class_id = c.id and seat = seats[1] and cancelled is null and name = who.o_name and phone = who.o_phone;
  return jsonb_build_object('seat', seats[1]);
end $$;

-- 管理者功能（需登入，且帳號在 admins 表內）
create or replace function public.admin_list_classes() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform _require_admin();
  return (select coalesce(jsonb_agg(_class_json(c, true) order by c.date, c.start, c.id), '[]'::jsonb) from classes c);
end $$;

create or replace function public.admin_save_class(p_id bigint, p_date text, p_start text, p_end text, p_state text, p_instructor text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare ins text; new_id bigint; ok boolean := true;
begin
  perform _require_admin();
  ins := regexp_replace(btrim(normalize(coalesce(p_instructor, ''), NFKC)), '\s+', ' ', 'g');
  if char_length(ins) > 60 then perform _fail('PT400', '教練姓名最多 60 個字'); end if;
  begin
    ok := p_date ~ '^\d{4}-\d{2}-\d{2}$' and to_char(p_date::date, 'YYYY-MM-DD') = p_date;
  exception when others then ok := false; end;
  if not ok or p_start !~ '^([01]\d|2[0-3]):[0-5]\d$' or p_end !~ '^([01]\d|2[0-3]):[0-5]\d$'
     or p_start >= p_end or p_state not in ('open', 'closed', 'cancelled') then
    perform _fail('PT400', '請確認日期、時段與課程狀態');
  end if;
  if p_id is not null then
    update classes set date = p_date, start = p_start, "end" = p_end, state = p_state, instructor = ins where id = p_id;
    if not found then perform _fail('PT404', '找不到課程'); end if;
    return jsonb_build_object('id', p_id);
  end if;
  insert into classes(date, start, "end", state, instructor) values (p_date, p_start, p_end, p_state, ins) returning id into new_id;
  return jsonb_build_object('id', new_id);
end $$;

create or replace function public.admin_delete_class(p_id bigint, p_confirmation text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n int; token text;
begin
  perform _require_admin();
  perform 1 from classes where id = p_id for update;
  if not found then perform _fail('PT404', '找不到課程'); end if;
  select count(*), md5(coalesce(string_agg(id::text, ',' order by id), '')) into n, token
    from bookings where class_id = p_id and cancelled is null;
  if n > 0 and p_confirmation is distinct from token then
    return jsonb_build_object('needs_confirmation', true, 'count', n, 'confirmation', token);
  end if;
  delete from classes where id = p_id;
  return '{"ok":true}'::jsonb;
end $$;

create or replace function public.admin_book_seat(p_class bigint, p_seat int, p_name text, p_phone text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c classes; who record;
begin
  perform _require_admin();
  select * into c from classes where id = p_class;
  if not found then perform _fail('PT404', '找不到課程'); end if;
  if p_seat not between 1 and 10 then perform _fail('PT400', '車位不存在'); end if;
  if (c.date || ' ' || c.start) <= _now_tw() or c.state = 'cancelled' then perform _fail('PT409', '本堂課已停止訂位'); end if;
  select * into who from _clean_identity(p_name, p_phone);
  insert into bookings(class_id, seat, name, phone) values (c.id, p_seat, who.o_name, who.o_phone)
    on conflict (class_id, seat) where cancelled is null do nothing;
  if not found then perform _fail('PT409', '這個車位已被預約，請選其他車位'); end if;
  return '{"ok":true}'::jsonb;
end $$;

create or replace function public.admin_cancel_seat(p_class bigint, p_seat int) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _require_admin();
  update bookings set cancelled = now() where class_id = p_class and seat = p_seat and cancelled is null;
  if not found then perform _fail('PT404', '找不到符合資料的有效訂位'); end if;
  return '{"ok":true}'::jsonb;
end $$;

-- 權限：預設全部收回，再個別開放
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.list_classes() to anon, authenticated;
grant execute on function public.book_seat(bigint, int, text, text) to anon, authenticated;
grant execute on function public.cancel_seat(bigint, int, text, text) to anon, authenticated;
grant execute on function public.cancel_by_identity(bigint, text, text) to anon, authenticated;
grant execute on function public.admin_list_classes() to authenticated;
grant execute on function public.admin_save_class(bigint, text, text, text, text, text) to authenticated;
grant execute on function public.admin_delete_class(bigint, text) to authenticated;
grant execute on function public.admin_book_seat(bigint, int, text, text) to authenticated;
grant execute on function public.admin_cancel_seat(bigint, int) to authenticated;

-- 建立管理者：先在 Authentication > Users 新增帳號（Auto Confirm），再把下面的 email 換成該帳號後執行
-- insert into public.admins(user_id) select id from auth.users where email = 'you@example.com';
