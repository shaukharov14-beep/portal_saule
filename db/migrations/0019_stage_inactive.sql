-- Этап клиента «Не работаем» (inactive): клиент в группе «Неактивные» воронки CRM.
alter table public.crm_accounts drop constraint if exists crm_accounts_stage_check;
alter table public.crm_accounts add constraint crm_accounts_stage_check
  check (stage in ('lead', 'talks', 'monitoring', 'declined', 'onboarding', 'active', 'growth', 'risk', 'pause', 'inactive'));
