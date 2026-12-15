-- Шаг 2 из 2. Выполнить ПОСЛЕ публикации цен канала на портале
-- («1С вручную» → «Подключение клиента» → «1. Цены в каталоге» → канал → «Опубликовать цены»).
-- Договоры в тенге с демо-типом цен «Оптовая KZT» переводятся на опубликованный тип цен портала.
-- Код канала — в строке ниже ('К1'); если публиковали другой канал, замените.
set search_path = public;

update contracts c set price_type_id = pt.id, updated_at = now()
from price_types pt
where pt.tenant_id = c.tenant_id and pt.guid_1c = 'portal:channel:' || 'К1'
  and c.active and c.currency = 'KZT'
  and c.price_type_id in (select id from price_types where guid_1c like 'demo-%');

select cp.name as "контрагент", c.number as "договор", pt.name as "тип цен",
       (select count(*) from prices x where x.price_type_id = c.price_type_id) as "цен"
from contracts c
join counterparties cp on cp.id = c.counterparty_id
left join price_types pt on pt.id = c.price_type_id
where c.active
order by 1;
