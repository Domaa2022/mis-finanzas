-- Aparta el ahorro programado en cuanto se registra el ingreso.
--
-- Antes, un aporte que esperaba el ingreso se hacía en la siguiente corrida horaria
-- del job. Ahora, al guardar un ingreso, se procesan en ese momento las programaciones
-- de esa cuenta que ya están en su fecha. El job sigue como respaldo.

create function public.apply_savings_on_income()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  v_today date := public.user_today(new.user_id);
begin
  for r in
    select id from public.savings_schedules
    where account_id = new.account_id and user_id = new.user_id
      and active and wait_for_income and next_run_on <= v_today
  loop
    begin
      perform public.process_savings_schedule(r.id, v_today);
    exception when others then
      -- Nunca impedir que se guarde el ingreso: el job horario lo vuelve a intentar.
      raise warning 'No se pudo apartar el ahorro programado %: %', r.id, sqlerrm;
    end;
  end loop;
  return null;
end;
$$;

revoke execute on function public.apply_savings_on_income() from public, anon, authenticated;

create trigger transactions_apply_savings_on_income
  after insert or update of kind, account_id, amount_cents, occurred_on on public.transactions
  for each row when (new.kind = 'income')
  execute function public.apply_savings_on_income();
