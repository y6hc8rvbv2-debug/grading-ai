begin;
alter table public.billing_accounts
 add column store_provider text check(store_provider in ('apple','google')),
 add column store_hold_until timestamptz;
-- Never expose receipt tokens or the random store account identifier to client DB roles.
create table public.store_bindings (
 school_id uuid primary key references public.billing_accounts(school_id) on delete cascade,
 owner_token uuid not null unique default gen_random_uuid(),
 provider text check(provider in ('apple','google')), receipt_hash text unique, sealed text,
 order_id text, checked_at timestamptz, retry_until timestamptz,
 hold_nonce uuid, hold_provider text
);
alter table public.store_bindings enable row level security;
revoke all on public.store_bindings from public,anon,authenticated;
grant select,insert,update,delete on public.store_bindings to service_role;
create index store_due on public.store_bindings(checked_at) where sealed is not null;

-- Serialize web checkout and native purchase against the same account row.
create function public.store_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='billing_prepaid' then
   perform 1 from public.billing_accounts where school_id=new.school_id for update;
   if exists(select 1 from public.billing_accounts where school_id=new.school_id and
      (store_provider is not null or store_hold_until>now())) then raise exception 'store_in_use'; end if;
 else
   if (new.store_provider is not null or new.store_hold_until>now()) and
     (new.subscription_id is not null or new.checkout_plan is not null or new.prepaid_until>now()) then raise exception 'store_in_use'; end if;
   if old.store_provider is not null and new.store_provider is not null and new.status<>'active' then raise exception 'store_in_use'; end if;
 end if;
 return new;
end $$;
revoke all on function public.store_guard() from public,anon,authenticated;
create trigger store_web before update on public.billing_accounts for each row execute function public.store_guard();
create trigger store_prepaid before insert on public.billing_prepaid for each row execute function public.store_guard();

create function public.store_apply(s uuid,op text,provider_in text,nonce uuid,receipt text default null,
 cipher text default null,order_in text default null,plan text default null,starts timestamptz default null,
 ends timestamptz default null,live boolean default false,observed timestamptz default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare a public.billing_accounts%rowtype; b public.store_bindings%rowtype; n int; m timestamptz;
begin
 if not (select enabled from public.billing_config where id) or provider_in not in ('apple','google') then raise exception 'disabled'; end if;
 select * into strict a from public.billing_accounts where school_id=s for update;
 select * into strict b from public.store_bindings where school_id=s for update;
 if op='release' then
   if nonce=b.hold_nonce then update public.billing_accounts set store_hold_until=null where school_id=s; end if;
   return true;
 end if;
 if op='hold' and (a.store_provider is not null or a.store_hold_until>now()) then raise exception 'busy'; end if;
 if op='sync' and (observed is null or observed<=b.checked_at) then raise exception 'stale'; end if;
 if op='sync' and not live then
   if receipt is distinct from b.receipt_hash or provider_in is distinct from b.provider then return false; end if;
   update public.store_bindings set checked_at=observed,retry_until=coalesce(retry_until,now()+interval '32 days') where school_id=s;
   if a.store_provider=provider_in then
     m:=date_trunc('month',now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo';
     update public.billing_accounts set store_provider=null,plan_id='free',status='free',personal=true,night=false,
       quota=10,period_start=m,period_end=m+interval '1 month',overage_enabled=false where school_id=s;
   end if;
   return false;
 end if;
 if a.subscription_id is not null or a.checkout_plan is not null or a.review_subscription_id is not null
   or a.prepaid_until>now() or (a.store_provider is null and a.status<>'free')
   or (a.store_provider is not null and (a.store_provider<>provider_in or b.receipt_hash<>receipt))
   or (a.store_hold_until>now() and provider_in<>b.hold_provider)
   or exists(select 1 from public.billing_prepaid where school_id=s and status='pending' and created_at>now()-interval '25 hours')
   then raise exception 'conflict'; end if;
 if op='hold' then
   update public.store_bindings set hold_nonce=nonce,hold_provider=provider_in where school_id=s;
   update public.billing_accounts set store_hold_until=now()+interval '15 minutes' where school_id=s;
   return true;
 end if;
 n:=case plan when 'personal-mini' then 100 when 'personal-light' then 200 when 'personal-standard' then 300 when 'personal-pro' then 1000 end;
 if op<>'sync' or n is null or receipt is null or cipher is null or order_in is null or not live or ends<=now() then raise exception 'invalid'; end if;
 -- Google startTime is the start of the whole subscription. Reset only on a new paid order.
 if a.store_provider=provider_in and b.receipt_hash=receipt then
   if b.order_id=order_in then starts:=a.period_start;
   elsif provider_in='google' then
     if ends<=a.period_end then raise exception 'old_order'; end if;
     starts:=least(a.period_end,now());
   end if;
 end if;
 update public.store_bindings set provider=provider_in,receipt_hash=receipt,sealed=cipher,order_id=order_in,
   checked_at=observed,retry_until=null,hold_nonce=null,hold_provider=null where school_id=s;
 update public.billing_accounts set store_provider=provider_in,store_hold_until=null,plan_id=plan,status='active',quota=n,
   personal=true,night=false,period_start=starts,period_end=ends,prepaid_until=null,overage_enabled=false where school_id=s;
 return true;
end $$;
revoke all on function public.store_apply(uuid,text,text,uuid,text,text,text,text,timestamptz,timestamptz,boolean,timestamptz) from public,anon,authenticated;
grant execute on function public.store_apply(uuid,text,text,uuid,text,text,text,text,timestamptz,timestamptz,boolean,timestamptz) to service_role;
commit;
